const { z } = require('zod');
const d = require('./domain');
const { createCustomerAuth } = require('./customer-auth');
const { setSessionCookie, clearSessionCookie } = require('./session-cookies');
function registerDriverAuth({ app, prisma, config, services, limit, io, sms }) {
  const service = createCustomerAuth({ prisma, config, services, sms, accountRole: 'DRIVER', registerDriver: async (tx, input) => {
    const { password, identityDocument,birthCertificate,drivingLicense,vehicleOwnershipDocument,vehicleEvidenceType, ...data } = input;
    const user = await tx.user.create({ data: { ...data, role: 'DRIVER', passwordHash: await d.hashPassword(password), phoneVerifiedAt: new Date() } });
    const {attachVerificationDocument}=require('./verification-documents');
    for(const [kind,reference] of [['NATIONAL_ID',identityDocument],['BIRTH_CERTIFICATE',birthCertificate],['DRIVING_LICENSE',drivingLicense],['VEHICLE_OWNERSHIP',vehicleOwnershipDocument]])if(reference)await attachVerificationDocument(tx,services,user.id,kind,reference,vehicleEvidenceType);
    return tx.user.update({ where: { id: user.id }, data: { identityDocumentId: identityDocument.id },include:{documents:{select:require('./verification-documents').documentSelect}} });
  } });
  const root = '/api/v1/auth/drivers';
  const code = { challengeId: z.string().uuid(), code: z.string().transform(d.digits).pipe(z.string().regex(/^\d{6}$/)) };
  app.post(root + '/otp/request', limit('driver-otp-send', 20, 3600), async (req, res) => {
    const input = z.object({ phone: d.phone, purpose: z.enum(['REGISTER', 'LOGIN', 'RESET_PASSWORD']) }).strict().parse(req.body);
    if (input.purpose !== 'REGISTER' && !await prisma.user.findUnique({ where: { role_phone: { role: 'DRIVER', phone: input.phone } } })) throw new d.HttpError(400, 'ابتدا ثبت‌نام ناوگان را تکمیل کنید.');
    res.set('Cache-Control', 'no-store').json(await service.requestCode(input));
  });
  app.post(root + '/otp/verify', limit('driver-otp-verify', 60, 900), async (req, res) => {
    const input = z.object({ ...code, remember: z.boolean().default(true),access:z.boolean().default(false) }).strict().parse(req.body);
    const outcome=await service.consume(input);
    if(outcome.registrationRequired)return res.set('Cache-Control','no-store').json(outcome);
    const { session } = outcome;
    setSessionCookie(res, session, config, input.remember);
    res.set('Cache-Control', 'no-store').json(session);
  });
  app.post(root + '/register', limit('driver-register', 10, 3600), async (req, res) => {
    const { challengeId, code: value, ...body } = req.body || {};
    const registration = d.driverRegistration.parse(body);
    const input = z.object(code).parse({ challengeId, code: value });
    if(!registration.noDrivingLicense&&!registration.drivingLicense)throw new d.HttpError(400,'گواهینامه را بارگذاری کنید یا گزینه «گواهینامه ندارم» را انتخاب کنید.');
    if(registration.noDrivingLicense&&registration.drivingLicense)throw new d.HttpError(400,'گواهینامه و گزینه نداشتن گواهینامه را هم‌زمان انتخاب نکنید.');
    const { session } = await service.consume({ ...input, registration });
    setSessionCookie(res, session, config);
    res.status(201).set('Cache-Control', 'no-store').json(session);
  });
  app.post(root + '/password/reset', limit('driver-reset', 20, 900), async (req, res) => {
    const input = z.object({ ...code, password: z.string().min(8).max(128) }).strict().parse(req.body);
    const { resetUserId } = await service.consume(input, true);
    io.in(`user:${resetUserId}`).disconnectSockets(true);
    clearSessionCookie(res, 'DRIVER', config);
    res.set('Cache-Control', 'no-store').json({ reset: true });
  });
}
module.exports = { registerDriverAuth };
