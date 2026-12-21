const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const multer = require('multer');
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID, randomBytes } = require('node:crypto');
const { z } = require('zod');
const d = require('./domain');
const { cookieToken, setSessionCookie, clearSessionCookie } = require('./session-cookies');
const { createCatalog } = require('./catalog');
const { createGeocoder } = require('./geocoding');
const { createPayments, lockRequest, settleEarning } = require('./payments');
const { pendingRequestCutoff, isPendingRequestExpired } = require('./request-expiry');
const { requiresCompleteProfile } = require('./customer-profile');
const { originAllowed } = require('./origin-policy');

function createApp({ prisma, redis, config, io, services: s, otpSms }) {
  const app = express();
  const catalog = createCatalog(prisma);
  const geocoder = createGeocoder({ redis, config });
  const payments = createPayments(prisma);
  const cashPayments = require('./cash-payments').createCashPayments(prisma);
  app.disable('x-powered-by');
  app.set('trust proxy', config.TRUST_PROXY);
  app.use(helmet());
  app.use((req,res,next)=>{
    const origin=req.get('Origin');
    if(!originAllowed(origin,req.path,config.origins))return res.status(403).json({error:'Origin is not allowed'});
    next();
  });
  app.use(cors({ origin: config.origins, credentials: true, exposedHeaders: ['X-Session-Expires-At'] }));
  app.use('/api/v1/operator/showrooms',express.json({limit:'12mb'}));
  app.use(express.json({ limit: '256kb', verify: (req,_res,buffer) => { req.bodyBytes=buffer.length; } }));
  const auth = async (req, res, next) => {
    try {
      req.token = req.headers.authorization?.replace(/^Bearer /, '') || cookieToken(req.headers.cookie, req.get('X-App-Role'));
      if (s.authenticateSession) {
        const session = await s.authenticateSession(req.token);
        req.user = session.user;
        res.set('X-Session-Expires-At', session.expiresAt.toISOString());
        // Refresh persistent cookies only; explicit logout always removes them.
        if (cookieToken(req.headers.cookie, req.user.role)) setSessionCookie(res, session, config, req.get("X-Session-Persistence") !== "browser");
      } else req.user = await s.authenticate(req.token);
      if(req.user.profileComplete===false&&/^\/api\/v1\/(hall|wallet|me)(\/|$)/.test(req.path)&&prisma.showroomAccount)req.user.showroomAccess=Boolean((await prisma.showroomAccount.findUnique({where:{userId:req.user.id}}))?.isActive);
      if (requiresCompleteProfile(req)) return res.status(403).json({ error: 'برای استفاده از این بخش، مشخصات هویتی حساب را تکمیل کنید.', code: 'PROFILE_INCOMPLETE' });
      if (require('./driver-verification').restrictedDriverAction(req)) throw new d.HttpError(403, require('./driver-verification').pendingMessage);
      next();
    } catch (e) { next(e); }
  };
  const role = value => (req, res, next) => req.user.role === value ? next() : next(new d.HttpError(403, `${value} role required`));
  const limit = (name, max, seconds) => async (req, res, next) => {
    try {
      const key = `limit:${name}:${req.user?.id || req.ip}`;
      const count = await redis.eval("local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end; return n", 1, key, seconds);
      if (count > max) { res.set('Retry-After', String(seconds)); throw new d.HttpError(429, 'Too many requests'); }
      next();
    } catch (e) { next(e); }
  };
  require('./customer-auth').registerCustomerAuth({ app, prisma, config, services: s, auth, role, limit, io, sms: otpSms });
  require('./verification-documents').registerVerificationDocuments({app,prisma,services:s,auth,role});
  require('./driver-verification').registerVerificationNotices({app,prisma,auth,role});
  require('./driver-auth').registerDriverAuth({ app, prisma, config, services: s, limit, io, sms: otpSms });
  require('./showrooms/routes').registerShowrooms({app,prisma,redis,config,auth,role,limit,services:s,sms:otpSms});
  require('./import-requests').registerImportRequests({app,prisma,redis,auth,limit});
  require('./operator/routes').registerOperator({app,prisma,redis,config,io,limit,geocoder});
  app.get('/health/live', (req, res) => res.json({ status: 'ok' }));
  const gatewayService=require('./gateway-payments').createGatewayPayments(prisma,config);
  require('./push-notifications').registerPush({app,prisma,config,auth,limit});
  const guestVehicleViolations=require('./guest-vehicle-violations').registerGuestVehicleViolations({app,auth,role,limit,config,redis,prisma});
  require('./gateway-routes').registerGateway({app,prisma,config,auth,role,limit,gatewayService,guestVehicleViolations});
  require('./unfinished-requests').registerUnfinished({app,prisma,auth,config});
  require('./reservations').registerReservations({app,prisma,auth,role,limit,gatewayService,config});
  require('./paid-vehicle-violations').registerPaidVehicleViolations({app,auth,role,limit,config,redis,prisma,gatewayService});
  app.get('/health/ready', async (req, res) => {
    try { await Promise.all([prisma.$queryRaw`SELECT 1`, redis.ping()]); res.json({ status: 'ok' }); }
    catch { res.status(503).json({ status: 'unavailable' }); }
  });
  app.use('/api', limit('api', 300, 60));
  require('./assistant').registerAssistant({app,auth,limit,config});
  app.get('/api/v1/services', (req, res) => res.json({ services: d.services }));
  app.get('/api/v1/vehicle-models', auth, async (req, res) => {
    const { q } = z.object({ q: z.string().max(100).default('') }).parse(req.query);
    res.json(await catalog.search(q));
  });
  app.get('/api/v1/locations/search', auth, limit('address-search', 40, 60), async (req, res) => {
    const { q } = z.object({ q: z.string().trim().min(3).max(150) }).parse(req.query);
    res.json(await geocoder.search(q));
  });
  require('./monitoring').registerMonitoring({ app, prisma, redis, config, auth, limit, geocoder, io, sms: otpSms, gatewayService });
  app.post('/api/v1/locations/reverse', auth, limit('reverse', 60, 60), async (req, res) => {
    const point = d.point.parse(req.body);
    const place = await geocoder.resolve(null, point);
    await redis.set(`place:${place.id}`, JSON.stringify(place), 'EX', 3600);
    res.json(place);
  });
  // Private image storage: never expose uploads as a static directory.
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 0 } });
  // Each driver may send two required images and one optional image; tolerate shared mobile/NAT IPs.
  app.post('/api/v1/documents', limit('upload', 30, 3600), upload.single('file'), async (req, res) => {
    const buffer = req.file?.buffer;
    let mimeType;
    if (buffer?.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) mimeType = 'image/jpeg';
    if (buffer?.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) mimeType = 'image/png';
    if (!buffer) throw new d.HttpError(400, 'تصویر مدرک دریافت نشد؛ فایل را دوباره انتخاب کنید.');
    if (!mimeType) throw new d.HttpError(400, 'تصویر مدرک باید JPG یا PNG باشد.');
    const storageKey = randomUUID();
    const token = randomBytes(32).toString('hex');
    await fs.mkdir(config.UPLOAD_DIR, { recursive: true });
    const filename = path.resolve(config.UPLOAD_DIR, storageKey);
    await fs.writeFile(filename, buffer, { flag: 'wx', mode: 0o600 });
    try {
      const doc = await prisma.document.create({ data: { storageKey, mimeType, uploadTokenHash: d.hash(token) } });
      res.status(201).json({ id: doc.id, token, expiresInSeconds: 86400 });
    } catch (e) { await fs.unlink(filename).catch(() => {}); throw e; }
  });
  app.get('/api/v1/documents/:id', auth, async (req, res) => {
    const doc = await prisma.document.findFirst({ where: { id: req.params.id, ownerId: req.user.id } });
    if (!doc) throw new d.HttpError(404, 'Document not found');
    res.set('Cache-Control', 'no-store').type(doc.mimeType).sendFile(path.resolve(config.UPLOAD_DIR, doc.storageKey));
  });
  app.post('/api/v1/auth/customers/register', limit('register', 10, 3600), async () => {
    throw new d.HttpError(410, 'ثبت‌نام مشتری فقط با تأیید شماره همراه انجام می‌شود.');
  });
  for (const [slug, userRole] of [['customers', 'CUSTOMER'], ['drivers', 'DRIVER']]) {
    app.post(`/api/v1/auth/${slug}/login`, limit('login', 10, 900), async (req, res) => {
      const input = z.object({ phone: d.phone, password: z.string().min(1).max(128), remember: z.boolean().default(true) }).strict().parse(req.body);
      const user = await prisma.user.findUnique({ where: { role_phone: { role: userRole, phone: input.phone } } });
      const fallback = '00000000000000000000000000000000:' + '00'.repeat(64);
      const correct = await d.verifyPassword(input.password, user?.passwordHash || fallback);
      if (!user || user.isActive === false || user.deletedAt || !correct) throw new d.HttpError(401, 'Invalid phone or password');
      const session = await s.session(user);
      setSessionCookie(res, session, config, input.remember);
      res.json(session);
    });
  }
  app.post('/api/v1/auth/logout', auth, async (req, res) => {
    if(config.WEB_PUSH_ENABLED)await prisma.pushSubscription.deleteMany({where:{userId:req.user.id,sessionHash:d.hash(req.token)}});
    await prisma.session.deleteMany({ where: { tokenHash: d.hash(req.token) } });
    clearSessionCookie(res, req.user.role, config);
    io.in(`user:${req.user.id}`).disconnectSockets(true);
    res.status(204).end();
  });
  app.get('/api/v1/me', auth, async (req, res) => {
    const user = await prisma.user.findUnique({ where: { id: req.user.id }, include: { vehicles: { include: { documents: { select: { id: true, mimeType: true } } } }, documents: { select: require('./verification-documents').documentSelect } } });
    res.json(s.safeUser(user));
  });
  app.post('/api/v1/me/vehicles', auth, role('CUSTOMER'), async (req, res) => {
    const input = d.vehicle.parse(req.body);
    const car = await prisma.$transaction(async tx => {
      const car = await tx.vehicle.create({ data: { userId: req.user.id, name: input.name, plate: input.plate } });
      for (const ref of input.documents) await s.claimDocument(tx, ref, req.user.id, car.id);
      return car;
    });
    res.status(201).json(car);
  });
  app.post('/api/v1/me/identity-document', auth, async (req, res) => {
    const ref = d.documentRef.parse(req.body);
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id=${req.user.id} FOR UPDATE`;
      if(req.user.role==='DRIVER')await require('./verification-documents').attachVerificationDocument(tx,s,req.user.id,'NATIONAL_ID',ref);
      else await s.claimDocument(tx, ref, req.user.id);
      await tx.user.update({ where: { id: req.user.id }, data: { identityDocumentId: ref.id, ...(req.user.role==='DRIVER'?{verificationStatus:req.user.verificationStatus==='NEEDS_CORRECTION'?'NEEDS_CORRECTION':'PENDING',verificationVersion:{increment:1},verificationNoticeSeenAt:null}: {}) } });
    });
    res.status(204).end();
  });
  require('./agreed-towing-price').registerAgreedTowingPrice({app,prisma,auth,role,limit});
  require('./wallet-receipts').registerWalletReceipts({app,prisma,config,auth,limit});
  require('./wallet-withdrawals').registerWalletWithdrawals({app,prisma,auth,role,limit});
  app.get('/api/v1/services/onsite',auth,(_req,res)=>res.set('Cache-Control','no-store').json(require('./onsite-services').catalog(config)));
  app.post('/api/v1/services/onsite/:service/estimate',auth,role('CUSTOMER'),limit('onsite-estimate',60,60),async(req,res)=>res.json(require('./onsite-services').estimate(req.params.service,require('./onsite-services').estimateSchema.parse(req.body),config)));
  app.post('/api/v1/requests/:id/payment/cash',auth,role('CUSTOMER'),async(req,res)=>{z.object({confirmed:z.literal(true)}).strict().parse(req.body);res.json(require('./gateway-payments').safePayment(await cashPayments.report(req.params.id,req.user.id),config.ZARINPAL_MODE));});
  app.post('/api/v1/requests/:id/payment/cash/confirm',auth,role('DRIVER'),async(req,res)=>{z.object({confirmed:z.literal(true)}).strict().parse(req.body);res.json(require('./gateway-payments').safePayment(await cashPayments.confirm(req.params.id,req.user.id,{allowUnreported:true}),config.ZARINPAL_MODE));});
  app.post('/api/v1/requests/towing/estimate', auth, role('CUSTOMER'), limit('estimate', 40, 60), async (req, res) => res.json(await s.estimateTowing(d.towing.omit({vehiclePlate:true}).extend({vehiclePlate:d.towing.shape.vehiclePlate.optional()}).parse(req.body))));
  app.post('/api/v1/requests/:id/parts-quote', auth, role('DRIVER'), async (req, res) => {
    const { amountToman } = z.object({ amountToman: z.number().int().min(0).max(1000000000) }).strict().parse(req.body);
    const request = await prisma.$transaction(async tx => {
      await lockRequest(tx, req.params.id);
      const request = await tx.assistanceRequest.findUnique({ where: { id: req.params.id } });
      if (!request || request.driverId !== req.user.id) throw new d.HttpError(404, 'Request not found');
      if (!require('./reservations').needsFinalQuote(request) || !['ARRIVED', 'COMPLETED'].includes(request.status)) throw new d.HttpError(409, 'Parts quote requires inspection');
      if (await tx.payment.findUnique({ where: { requestId: request.id } })) throw new d.HttpError(409, 'Payment amount is already locked');
      const result = await tx.assistanceRequest.update({ where: { id: request.id }, data: { partsQuoteToman: amountToman, partsQuoteVersion: { increment: 1 }, partsApprovedToman: null, partsApprovedAt: null } });
      await tx.outbox.create({ data: { requestId: request.id } });
      return result;
    });
    res.json(request);
  });
  app.post('/api/v1/requests/:id/parts-quote/approve', auth, role('CUSTOMER'), async (req, res) => {
    const { version } = z.object({ version: z.number().int().positive() }).strict().parse(req.body);
    res.json(await prisma.$transaction(async tx => {
      await lockRequest(tx, req.params.id);
      const request = await tx.assistanceRequest.findUnique({ where: { id: req.params.id } });
      if (!request || request.customerId !== req.user.id) throw new d.HttpError(404, 'Request not found');
      if (request.status === 'CANCELLED' || request.partsQuoteVersion !== version || request.partsQuoteToman == null) throw new d.HttpError(409, 'Parts quote changed; reload');
      const updated = await tx.assistanceRequest.update({ where: { id: request.id }, data: { partsApprovedToman: request.partsQuoteToman, partsApprovedAt: new Date() } });
      await tx.outbox.create({ data: { requestId: request.id } });
      return updated;
    }));
  });
  app.get('/api/v1/requests/:id/payment', auth, async (req, res) => {
    const request = await s.ownedRequest(req.params.id, req.user);
    res.json(require('./gateway-payments').safePayment(await prisma.payment.findUnique({ where: { requestId: request.id } }),config.ZARINPAL_MODE));
  });
  app.post('/api/v1/requests/:id/payment', auth, role('CUSTOMER'), async (req, res) => res.status(201).json(require('./gateway-payments').safePayment(await payments.getOrCreate(req.params.id, req.user.id),config.ZARINPAL_MODE)));
  app.post('/api/v1/requests/:id/payment/report', auth, role('CUSTOMER'), async (req, res) => {
    throw new d.HttpError(410, 'Manual transfers have been replaced by online payment');
  });
  app.get('/api/v1/drivers/earnings', auth, role('DRIVER'), async (req, res) => {
    const [entries, total] = await Promise.all([prisma.driverEarning.findMany({ where: { driverId: req.user.id }, orderBy: { createdAt: 'desc' }, take: 50 }), prisma.driverEarning.aggregate({ where: { driverId: req.user.id }, _sum: { amountToman: true } })]);
    res.json({ entries, totalToman: total._sum.amountToman || 0 });
  });
  for (const [slug, service, schema] of [['towing', 'TOWING', d.towing], ['repair', 'REPAIR', d.repair],['carwash','MOBILE_CARWASH',require('./onsite-services').schema],['maintenance','PERIODIC_SERVICE',require('./onsite-services').schema],['inspection','INSPECTION',require('./onsite-services').schema]]) {
    app.post(`/api/v1/requests/${slug}`, auth, role('CUSTOMER'), limit('create-request', 20, 3600), async (req, res) => {
      res.status(201).json(await s.createRequest(req.user, schema.parse(req.body), service));
    });
  }
  app.post('/api/v1/requests/:id/commission-confirm', auth, role('DRIVER'), async (req, res) => {
    z.object({ confirmed: z.literal(true) }).strict().parse(req.body);
    const outcome=await prisma.$transaction(async tx=>{
      await lockRequest(tx,req.params.id);
      const request=await tx.assistanceRequest.findUnique({where:{id:req.params.id}});
      if(!request||request.driverId!==req.user.id)throw new d.HttpError(404,'Request not found');
      if(request.status!=='ARRIVED'||(require('./reservations').needsFinalQuote(request)&&(!request.operationsStartedAt||request.partsApprovedToman==null)))throw new d.HttpError(409,'Operations must start before commission confirmation');
      const payment=await tx.payment.findUnique({where:{requestId:request.id}});
      const paid=payment?.status==='VERIFIED'||config.ZARINPAL_MODE!=='live'&&payment?.status==='SANDBOX_VERIFIED';
      if(!paid){
        if(payment&&!['AWAITING_TRANSFER','AWAITING_PAYMENT','REJECTED'].includes(payment.status))throw new d.HttpError(409,'ابتدا پرداخت در جریان را تعیین تکلیف کنید.');
        return {needsCash:true};
      }
      if(request.driverCommissionConfirmedAt)return {request};
      const updated=await tx.assistanceRequest.update({where:{id:request.id},data:{driverCommissionConfirmedAt:new Date()}});
      await tx.outbox.create({data:{requestId:request.id}});return {request:updated};
    });
    if(outcome.needsCash){
      await cashPayments.confirm(req.params.id,req.user.id,{allowUnreported:true});
      res.json(await prisma.$transaction(tx=>tx.assistanceRequest.findUnique({where:{id:req.params.id}})));
    }else res.json(outcome.request);
  });
  app.post('/api/v1/requests/:id/operations/start', auth, role('DRIVER'), async (req, res) => {
    res.json(await prisma.$transaction(async tx => {
      await lockRequest(tx, req.params.id);
      const request = await tx.assistanceRequest.findUnique({ where: { id: req.params.id } });
      if (!request || request.driverId !== req.user.id) throw new d.HttpError(404, 'Request not found');
      if (!require('./reservations').needsFinalQuote(request) || request.status !== 'ARRIVED' || request.partsApprovedToman == null) throw new d.HttpError(409, 'Approved parts quote required before operations');
      if (request.operationsStartedAt) return request;
      const result = await tx.assistanceRequest.update({ where: { id: request.id }, data: { operationsStartedAt: new Date() } });
      await tx.outbox.create({ data: { requestId: request.id } });
      return result;
    }));
  });
  app.get('/api/v1/requests', auth, async (req, res) => {
    const { page } = z.object({ page: z.coerce.number().int().positive().max(10000).default(1) }).parse(req.query);
    const rows = await prisma.assistanceRequest.findMany({ where: req.user.role === 'CUSTOMER' ? { customerId: req.user.id } : { driverId: req.user.id }, orderBy: { createdAt: 'desc' }, take: 50, skip: (page - 1) * 50, include: { customer: { select: { fullName: true } }, driver: { select: { fullName: true } }, payment: { select: { status: true, amountToman: true, driverShareToman: true, method:true, cashReportedAt:true, checkouts: { where: { mode: 'live', status: 'VERIFIED' }, select: { id: true }, take: 1 } } } } });
    const now = new Date();
    res.json(rows.map(row => isPendingRequestExpired(row, now) ? { ...row, status: 'EXPIRED' } : row));
  });
  app.get('/api/v1/drivers/requests/available', auth, role('DRIVER'), async (req, res) => {

    const requests = await prisma.assistanceRequest.findMany({ where: { status: 'PENDING', driverId: null, operatorConfirmedAt: null, createdAt: { gt: pendingRequestCutoff() }, service: { in: req.user.services } }, select: { customer: { select: { fullName: true } }, id: true, service: true, vehicleName: true, originLat: true, originLng: true, originAddress: true, destinationAddress: true, destinationLat: true, destinationLng: true, distanceMeters: true, priceToman: true, pricingBreakdown: true, createdAt: true }, orderBy: { createdAt: 'desc' }, take: 50 });
    res.json(requests);
  });
  app.get('/api/v1/requests/:id', auth, async (req, res) => res.json(await s.ownedRequest(req.params.id, req.user)));
  app.get('/api/v1/requests/:id/tracking', auth, async (req, res) => {
    const request = await s.ownedRequest(req.params.id, req.user);
    if (['CANCELLED', 'COMPLETED', 'EXPIRED'].includes(request.status)) throw new d.HttpError(409, 'Tracking has ended');
    res.json(await s.tracking(request));
  });
  app.post('/api/v1/requests/:id/accept', auth, role('DRIVER'), async (req, res) => {
    const request = await prisma.$transaction(async tx => {
      // Serialize acceptance per driver; conditional update prevents two drivers accepting one request.
      await tx.$queryRaw`SELECT id FROM "User" WHERE id=${req.user.id} FOR UPDATE`;
      require('./driver-verification').assertVerifiedDriver(await tx.user.findUnique({where:{id:req.user.id}}));
      await require('./driver-balance').assertDriverCredit(tx,req.user.id);
      if(config.RESERVATION_ENABLED)await require('./unfinished-requests').assertNoUnfinished(tx,req.user,config);
      const loc = await tx.driverLocation.findUnique({ where: { driverId: req.user.id } });
      if (!loc || Date.now() - loc.recordedAt.getTime() > config.LOCATION_MAX_AGE_SECONDS * 1000) throw new d.HttpError(409, 'Send a fresh GPS location before accepting');
      const active = await tx.assistanceRequest.count({ where: { driverId: req.user.id, status: { in: ['ACCEPTED', 'ARRIVED'] } } });
      if (active) throw new d.HttpError(409, 'Driver already has an active request');
      const now = new Date();
      const updated = await tx.assistanceRequest.updateMany({ where: { id: req.params.id, status: 'PENDING', driverId: null, operatorConfirmedAt: null, createdAt: { gt: pendingRequestCutoff(now) }, service: { in: req.user.services } }, data: { driverId: req.user.id, status: 'ACCEPTED', acceptedAt: now } });
      if (!updated.count) throw new d.HttpError(409, 'Request unavailable or unsupported service');
      await tx.outbox.create({ data: { requestId: req.params.id } });
      const assigned = await tx.assistanceRequest.findUnique({ where: { id: req.params.id } });
      await require('./operator/locations').captureRequestLocations(tx, assigned, {id:req.user.id,role:'SYSTEM',name:'پذیرش امدادگر'}, 'DRIVER_ACCEPTED', config.LOCATION_MAX_AGE_SECONDS || 120);
      return assigned;
    });
    res.json(request);
  });
  app.patch('/api/v1/requests/:id/status', auth, async (req, res) => {
    const { status } = z.object({ status: z.enum(['ARRIVED', 'COMPLETED', 'CANCELLED']) }).strict().parse(req.body);
    const request = await s.ownedRequest(req.params.id, req.user);
    const allowed = req.user.role === 'CUSTOMER' ? status === 'CANCELLED' && ['PENDING','AWAITING_RESERVATION'].includes(request.status) : (request.driverId === req.user.id && ((request.status === 'ACCEPTED' && status === 'ARRIVED') || (request.status === 'ARRIVED' && status === 'COMPLETED')));
    if (!allowed) throw new d.HttpError(409, 'Invalid status transition');
    if(status==='CANCELLED'&&request.reservationRequiredToman){await require('./reservations').cancelForNoAgreement(prisma,request.id,req.user);return res.json(await s.ownedRequest(request.id,req.user));}
    await prisma.$transaction(async tx => {
      await lockRequest(tx, request.id);
      if (status === 'COMPLETED') {
        const payment = await tx.payment.findUnique({ where: { requestId: request.id } });
        if (!payment || !['VERIFIED', ...(config.ZARINPAL_MODE === 'live' ? [] : ['SANDBOX_VERIFIED'])].includes(payment.status)) throw new d.HttpError(409, 'Payment must be verified before completion');
      }
      if (status === 'COMPLETED' && require('./reservations').needsFinalQuote(request)) {
        const fresh = await tx.assistanceRequest.findUnique({ where: { id: request.id }, include: { payment: true } });
        if (!fresh.operationsStartedAt || fresh.partsApprovedToman == null || !fresh.driverCommissionConfirmedAt) throw new d.HttpError(409, 'Operations and driver commission confirmation required before completion');
      }
      if (status === 'CANCELLED') {
        const payment = await tx.payment.findUnique({ where: { requestId: request.id } });
        if (payment && ['SUBMITTED', 'VERIFIED', 'GATEWAY_PENDING', 'REFUND_REQUIRED'].includes(payment.status)) throw new d.HttpError(409, 'Contact support for payment refund before cancellation');
      }
      const updated = await tx.assistanceRequest.updateMany({ where: { id: request.id, status: request.status }, data: { status } });
      if (!updated.count) throw new d.HttpError(409, 'Request changed; reload');
      await tx.outbox.create({ data: { requestId: request.id } });
      if (status === 'COMPLETED') await settleEarning(tx, request.id);
    });
    res.json(await s.ownedRequest(request.id, req.user));
  });
  app.put('/api/v1/drivers/location', auth, role('DRIVER'), limit('gps', 120, 60), async (req, res) => res.json(await s.updateLocation(req.user, d.location.parse(req.body))));
  app.use((req, res) => res.status(404).json({ error: 'Route not found' }));
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof z.ZodError) return res.status(400).json({ error: 'Validation failed', issues: err.issues });
    if (req.path.includes('/market') && err.code === 'P2002') return res.status(409).json({ error: 'Market record already exists' });
    if (req.path.includes('/market') && err.code === 'P2025') return res.status(404).json({ error: 'Market record not found' });
    if (req.path.includes('/market') && err.code === 'P2003') return res.status(400).json({ error: 'Invalid market reference' });
    if(err.code==='P2002'&&req.path.includes('/receipts'))return res.status(409).json({error:'تصویر رسید یا شماره پیگیری بانکی قبلاً ثبت شده است.'});
    if(err.code==='P2002'&&req.path.includes('/withdrawals'))return res.status(409).json({error:'شماره پیگیری بانکی قبلاً برای یک برداشت ثبت شده است.'});
    if (err.code === 'P2002') return res.status(409).json({ error: req.path.includes('payment') || req.path.includes('wallet') ? 'Payment attempt already exists' : 'Phone or national ID already registered for this role' });
    if (req.path === '/api/v1/documents' && err.status === 429) return res.status(429).json({ error: 'سقف ساعتی بارگذاری مدارک از این اینترنت پر شده است؛ حدود یک ساعت بعد دوباره تلاش کنید.' });
    if (err instanceof multer.MulterError) {
      const message = err.code === 'LIMIT_FILE_SIZE' ? 'حجم تصویر از حد مجاز بیشتر است؛ تصویر را کم‌حجم‌تر انتخاب کنید.'
        : err.code === 'LIMIT_UNEXPECTED_FILE' ? 'فقط یک تصویر مدرک را در هر بار بارگذاری انتخاب کنید.'
        : 'بارگذاری تصویر کامل نشد؛ فایل را دوباره انتخاب کنید.';
      return res.status(400).json({ error: message });
    }
    const status = err.status >= 400 && err.status < 500 ? err.status : err.status === 503 ? 503 : err instanceof d.HttpError && err.status === 502 ? 502 : 500;
    if (status === 500) console.error({ error: err.message, code: err.code });
    res.status(status).json({ error: status === 500 ? 'Internal server error' : err.message });
  });
  return app;
}
module.exports = { createApp };
