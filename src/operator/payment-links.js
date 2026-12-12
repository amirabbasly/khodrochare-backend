'use strict';
const { z } = require('zod');
const { randomUUID } = require('node:crypto');
const { HttpError, hash } = require('../domain');
const { createZarinpal } = require('../zarinpal');

function registerPaymentLinks({ app, root, prisma, config, limit }) {
  const provider = createZarinpal(config);
  const inputSchema = z.object({
    driverId: z.string().uuid(),
    amountToman: z.number().int().min(require('../gateway-limits').gatewayMinimum(config)).max(100000000),
    note: z.string().trim().min(2).max(160),
    durationMinutes: z.number().int().min(30).max(45*24*60),
  }).strict();
  const present = (item) => ({
    id: item.id, driverId: item.driverId, driverName: item.driver.fullName,
    phone: item.driver.phone, amountToman: item.amountToman, note: item.note,
    createdByName: item.createdByName, createdAt: item.createdAt,
    expiresAt: item.expiresAt, paidAt: item.paidAt,
    status: item.status === 'PAID' ? 'PAID' : item.expiresAt <= new Date() ? 'EXPIRED' : item.status,
    paymentUrl: item.checkout?.status === 'PENDING' && item.status !== 'PAID' && item.expiresAt > new Date() && provider.redirect(item.checkout.authority, item.checkout.mode) ? require('../payment-entry-url').paymentEntryUrl(provider.redirect(item.checkout.authority, item.checkout.mode)) : null,
    refId: item.checkout?.refId || null, gatewayStatus: item.checkout?.status || null,
  });

  app.get(root + '/finance/payment-links', async (_req, res) => {
    const items = await prisma.operatorPaymentLink.findMany({
      orderBy: { createdAt: 'desc' }, take: 200,
      include: { driver: { select: { fullName: true, phone: true } }, checkout: true },
    });
    res.json({ items: items.map(present) });
  });

  app.get(root + '/finance/payment-links/:id', async (req, res) => {
    const id = z.string().uuid().parse(req.params.id);
    const item = await prisma.operatorPaymentLink.findUnique({ where: { id }, include: { driver: { select: { fullName: true, phone: true } }, checkout: true } });
    if (!item) throw new HttpError(404, 'لینک پرداخت پیدا نشد.');
    res.json({ item: present(item) });
  });

  app.post(root + '/finance/payment-links', limit('operator-payment-link', 20, 3600), async (req, res) => {
    const input = inputSchema.parse(req.body);
    if (provider.mode !== 'live') throw new HttpError(503, 'درگاه پرداخت واقعی فعال نیست؛ لینک دریافت وجه ساخته نشد.');
    const driver = await prisma.user.findFirst({ where: { id: input.driverId, role: 'DRIVER', isActive: true, deletedAt: null }, select: { id: true, fullName: true, phone: true } });
    if (!driver || !/^09\d{9}$/.test(driver.phone)) throw new HttpError(400, 'امدادگر فعال با شماره همراه معتبر انتخاب کنید.');
    const id = randomUUID();
    const expiresAt = new Date(Date.now() + input.durationMinutes * 60000);
    const link = await prisma.operatorPaymentLink.create({ data: {
      id, driverId: driver.id, amountToman: input.amountToman, note: input.note,
      expiresAt, createdById: req.operatorActor.id, createdByName: req.operatorActor.name,
    } });
    let checkout;
    try {
      checkout = await prisma.gatewayCheckout.create({ data: {
        id: randomUUID(), userId: driver.id, purpose: 'OPERATOR_LINK', operatorPaymentLinkId: link.id,
        amountToman: input.amountToman, mode: provider.mode, idempotencyKey: randomUUID(),
        merchantHash: hash(provider.merchant()),
      } });
      const callback = new URL(config.PAYMENT_CALLBACK_URL || 'https://api.khodrochare.ir/api/v1/payments/zarinpal/callback');
      callback.searchParams.set('checkout', checkout.id);
      const result = await provider.request({ amountToman: input.amountToman, callbackUrl: callback.href, description: 'پرداخت مالی امدادگر خودرو چاره', mobile: driver.phone, expireIn: input.durationMinutes * 60 });
      checkout = await prisma.gatewayCheckout.update({ where: { id: checkout.id }, data: { authority: result.authority, status: 'PENDING' } });
    } catch (error) {
      await prisma.operatorPaymentLink.update({ where: { id }, data: { status: 'FAILED' } });
      if (checkout) await prisma.gatewayCheckout.updateMany({ where: { id: checkout.id, status: 'CREATING' }, data: { status: 'FAILED', errorCode: 'REQUEST_FAILED' } });
      throw error;
    }
    const item = await prisma.operatorPaymentLink.findUnique({ where: { id }, include: { driver: { select: { fullName: true, phone: true } }, checkout: true } });
    res.status(201).json({ item: present(item) });
  });
}
module.exports = { registerPaymentLinks };
