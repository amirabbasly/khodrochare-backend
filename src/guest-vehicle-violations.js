const { randomBytes, timingSafeEqual } = require('node:crypto');
const { z } = require('zod');
const { HttpError, hash } = require('./domain');
const { input, createVehicleViolations } = require('./vehicle-violations');
const { createZarinpal } = require('./zarinpal');

const purchase = z.object({
  ...input.shape,
  variant: z.enum(['SUMMARY', 'DETAIL']),
  idempotencyKey: z.string().uuid(),
  accessToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
}).strict();
const amount = Object.freeze({ SUMMARY: 39000, DETAIL: 49000 });

function createGuestVehicleViolations({ prisma, config, redis, fetchImpl, provider = createZarinpal(config) }) {
  const upstream = createVehicleViolations({ config, redis, fetchImpl });
  async function authorized(id, token) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw new HttpError(404, 'Order not found');
    const order = await prisma.guestVehicleViolationOrder.findUnique({ where: { id } });
    if (!order || order.accessExpiresAt <= new Date() || !timingSafeEqual(Buffer.from(hash(token)), Buffer.from(order.accessTokenHash))) throw new HttpError(404, 'Order not found');
    return order;
  }
  async function checkout(body) {
    const { variant, idempotencyKey, accessToken, ...values } = purchase.parse(body);
    if (!config.VEHICLE_VIOLATION_TOKEN?.trim()) throw new HttpError(503, 'Vehicle inquiry is unavailable');
    if (provider.mode !== 'live') throw new HttpError(503, 'Live gateway is required for guest inquiries');
    const accessExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const order = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${idempotencyKey}))::text AS locked`;
      const existing = await tx.guestVehicleViolationOrder.findUnique({ where: { idempotencyKey } });
      if (existing) {
        if (existing.accessTokenHash !== hash(accessToken) || existing.variant !== variant || JSON.stringify(existing.input) !== JSON.stringify(values)) throw new HttpError(409, 'Order details changed');
        return existing;
      }
      return tx.guestVehicleViolationOrder.create({ data: { idempotencyKey, accessTokenHash: hash(accessToken), accessExpiresAt, variant, amountToman: amount[variant], input: values, mode: provider.mode, merchantHash: hash(provider.merchant()) } });
    });
    if (order.paymentStatus === 'PENDING' && order.authority) return { orderId: order.id, amountToman: order.amountToman, paymentStatus: order.paymentStatus, url: provider.redirect(order.authority, order.mode), expiresAt: order.accessExpiresAt };
    if (order.paymentStatus !== 'CREATING') throw new HttpError(409, 'This payment attempt is already closed');
    const lease = await prisma.guestVehicleViolationOrder.updateMany({ where: { id: order.id, paymentStatus: 'CREATING', authority: null }, data: { errorCode: 'REQUESTING' } });
    if (!lease.count) throw new HttpError(409, 'Payment request is being created');
    try {
      const callback = new URL(config.PAYMENT_CALLBACK_URL);
      callback.searchParams.set('checkout', order.id);
      const bank = await provider.request({ amountToman: order.amountToman, callbackUrl: callback.href, description: 'پرداخت استعلام خلافی خودرو چاره', mobile: values.mobile });
      const saved = await prisma.guestVehicleViolationOrder.update({ where: { id: order.id }, data: { authority: bank.authority, paymentStatus: 'PENDING', errorCode: null } });
      return { orderId: saved.id, amountToman: saved.amountToman, paymentStatus: saved.paymentStatus, url: provider.redirect(bank.authority, saved.mode), expiresAt: saved.accessExpiresAt };
    } catch (error) {
      await prisma.guestVehicleViolationOrder.updateMany({ where: { id: order.id, paymentStatus: 'CREATING' }, data: { paymentStatus: 'FAILED', errorCode: 'REQUEST_FAILED' } });
      throw error;
    }
  }
  async function verifyCallback(id, authority, status) {
    const order = await prisma.guestVehicleViolationOrder.findUnique({ where: { id } });
    if (!order || !order.authority || order.authority !== authority) throw new HttpError(404, 'Payment attempt not found');
    if (order.paymentStatus === 'VERIFIED' || order.paymentStatus === 'REFUND_REQUIRED') return order;
    if (status !== 'OK') return prisma.guestVehicleViolationOrder.update({ where: { id }, data: { paymentStatus: 'CANCELLED', errorCode: 'GATEWAY_CANCELLED' } });
    if (order.merchantHash !== hash(provider.merchant(order.mode))) throw new HttpError(409, 'Payment credentials changed');
    const verified = await provider.verify(order);
    return prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "GuestVehicleViolationOrder" WHERE id=${id} FOR UPDATE`;
      const current = await tx.guestVehicleViolationOrder.findUnique({ where: { id } });
      if (current.paymentStatus === 'VERIFIED' || current.paymentStatus === 'REFUND_REQUIRED') return current;
      return tx.guestVehicleViolationOrder.update({ where: { id }, data: { paymentStatus: 'VERIFIED', refId: verified.refId, paidAt: new Date(), errorCode: null } });
    });
  }
  async function get(id, token) {
    const order = await authorized(id, token);
    return { id: order.id, variant: order.variant, amountToman: order.amountToman, paymentStatus: order.paymentStatus, queryStatus: order.queryStatus, expiresAt: order.accessExpiresAt, result: order.paymentStatus === 'VERIFIED' && order.queryStatus === 'READY' ? order.result : null, claimed: Boolean(order.claimedById) };
  }
  async function fulfill(id, token) {
    const order = await authorized(id, token);
    if (order.paymentStatus !== 'VERIFIED') throw new HttpError(402, 'Payment must be verified before inquiry');
    if (order.queryStatus === 'READY') return get(id, token);
    if (order.queryStatus !== 'PENDING' || order.attempts !== 0) throw new HttpError(409, 'This paid inquiry has already been started; contact support if no result appears');
    const started = await prisma.guestVehicleViolationOrder.updateMany({ where: { id, paymentStatus: 'VERIFIED', queryStatus: 'PENDING', attempts: 0 }, data: { queryStatus: 'QUERYING', queryStartedAt: new Date(), attempts: 1 } });
    if (!started.count) return get(id, token);
    try {
      const raw = order.variant === 'SUMMARY' ? await upstream.inquireSummary(`guest:${order.id}`, order.input) : await upstream.inquire(`guest:${order.id}`, order.input);
      await prisma.guestVehicleViolationOrder.updateMany({ where: { id, paymentStatus: 'VERIFIED', queryStatus: 'QUERYING' }, data: { queryStatus: 'READY', result: raw } });
    } catch {
      await prisma.guestVehicleViolationOrder.updateMany({ where: { id, paymentStatus: 'VERIFIED', queryStatus: 'QUERYING' }, data: { queryStatus: 'FAILED', paymentStatus: 'REFUND_REQUIRED', errorCode: 'INQUIRY_FAILED' } });
    }
    return get(id, token);
  }
  async function claim(id, token, userId) {
    await authorized(id, token);
    const changed = await prisma.guestVehicleViolationOrder.updateMany({ where: { id, accessTokenHash: hash(token), accessExpiresAt: { gt: new Date() }, claimedById: null }, data: { claimedById: userId, claimedAt: new Date() } });
    if (!changed.count) {
      const existing = await prisma.guestVehicleViolationOrder.findFirst({ where: { id, accessTokenHash: hash(token), claimedById: userId } });
      if (!existing) throw new HttpError(409, 'Order cannot be claimed');
    }
    return get(id, token);
  }
  return { checkout, get, fulfill, claim, verifyCallback };
}

function registerGuestVehicleViolations({ app, auth, role, limit, config, redis, prisma, fetchImpl, provider }) {
  const service = createGuestVehicleViolations({ prisma, config, redis, fetchImpl, provider });
  const id = req => z.string().uuid().parse(req.params.id);
  const token = req => req.get('X-Guest-Access-Token');
  app.post('/api/v1/guest/vehicles/violations/checkout', limit('guest-violation-checkout', 8, 3600), async (req, res) => res.set('Cache-Control', 'no-store').status(201).json(await service.checkout(req.body)));
  app.get('/api/v1/guest/vehicles/violations/orders/:id', limit('guest-violation-read', 60, 3600), async (req, res) => res.set('Cache-Control', 'no-store').json(await service.get(id(req), token(req))));
  app.post('/api/v1/guest/vehicles/violations/orders/:id/result', limit('guest-violation-query', 5, 3600), async (req, res) => { z.object({}).strict().parse(req.body); res.set('Cache-Control', 'no-store').json(await service.fulfill(id(req), token(req))); });
  app.post('/api/v1/guest/vehicles/violations/orders/:id/claim', auth, role('CUSTOMER'), async (req, res) => res.set('Cache-Control', 'no-store').json(await service.claim(id(req), token(req), req.user.id)));
  return service;
}

module.exports = { createGuestVehicleViolations, registerGuestVehicleViolations, purchase, amount };
