const { HttpError } = require('./domain');
const { isRequestExpired } = require('./request-expiry');
function splitAmount(service, serviceToman, partsToman = 0) {
  if (!['REPAIR', 'TOWING','MOBILE_CARWASH','PERIODIC_SERVICE','INSPECTION'].includes(service)) throw new HttpError(400, 'Unsupported payment service');
  const amountToman = serviceToman + partsToman;
  if (![serviceToman, partsToman].every(n => Number.isSafeInteger(n) && n >= 0) || (amountToman < 1 && service !== 'PERIODIC_SERVICE') || amountToman > 2147483647) throw new HttpError(400, 'Invalid payment amount');
  const commissionPercent = service === 'TOWING' ? 20 : 30;
  const commissionToman = Math.round(amountToman * commissionPercent / 100);
  return { serviceToman, partsToman, amountToman, commissionPercent, commissionToman, driverShareToman: amountToman - commissionToman };
}
async function lockRequest(tx, id) { await tx.$queryRaw`SELECT id FROM "AssistanceRequest" WHERE id=${id} FOR UPDATE`; }
async function settleEarning(tx, requestId) {
  const request = await tx.assistanceRequest.findUnique({ where: { id: requestId }, include: { payment: true } });
  if (!request || ['CANCELLED', 'EXPIRED'].includes(request.status) || !request.driverId || request.payment?.status !== 'VERIFIED') return;
  const payment = request.payment;
  if(request.reservationRequiredToman)await require('./reservations').applyReservation(tx,request.id);
  await tx.driverEarning.createMany({ data: [{ paymentId: payment.id, driverId: request.driverId, amountToman: payment.driverShareToman, commissionToman: payment.commissionToman }], skipDuplicates: true });
}
function createPayments(prisma) {
  async function getOrCreate(requestId, customerId) {
    return prisma.$transaction(async tx => {
      await lockRequest(tx, requestId);
      const request = await tx.assistanceRequest.findUnique({ where: { id: requestId } });
      if (!request || request.customerId !== customerId) throw new HttpError(404, 'Request not found');
      if (request.status === 'CANCELLED') throw new HttpError(409, 'Cancelled request cannot be paid');
      if (isRequestExpired(request)) throw new HttpError(409, 'Expired request cannot be paid');
      const existing = await tx.payment.findUnique({ where: { requestId }, include: { attempts: { orderBy: { createdAt: 'desc' }, take: 1 } } });
      if (existing) return existing;
      if (request.priceToman == null) throw new HttpError(409, 'Final service amount requires agreement');
      if (require('./reservations').needsFinalQuote(request) && request.partsApprovedToman == null) throw new HttpError(409, 'Parts quote must be approved before payment');
      const amounts = splitAmount(request.service, request.priceToman, request.partsApprovedToman || 0);
      const reservation=await require('./reservations').heldReservation(tx,request);
      const reservationToman=reservation?.amountToman||0;
      const payment=await tx.payment.create({ data: { requestId, ...amounts,reservationToman, ...((amounts.amountToman-reservationToman)===0?{status:'VERIFIED',method:reservationToman?'RESERVATION':'FREE',verifiedAt:new Date()}: {}) }, include: { attempts: true } });
      if(reservationToman&&payment.status==='VERIFIED')await settleEarning(tx,requestId);
      return payment;
    });
  }
  async function submit(requestId, customerId, input) {
    return prisma.$transaction(async tx => {
      await lockRequest(tx, requestId);
      const request = await tx.assistanceRequest.findUnique({ where: { id: requestId } });
      if (!request || request.customerId !== customerId) throw new HttpError(404, 'Request not found');
      const payment = await tx.payment.findUnique({ where: { requestId } });
      if (!payment || request.status === 'CANCELLED' || isRequestExpired(request) || !['AWAITING_TRANSFER', 'REJECTED'].includes(payment.status)) throw new HttpError(409, 'Payment cannot be submitted in this state');
      const transferredAt = new Date(input.transferredAt);
      if (transferredAt > new Date(Date.now() + 60000) || transferredAt.getTime() < payment.createdAt.getTime() - 60000) throw new HttpError(400, 'Invalid transfer time');
      await tx.paymentAttempt.create({ data: { paymentId: payment.id, bankReference: input.bankReference, transferredAt } });
      const updated = await tx.payment.update({ where: { id: payment.id }, data: { status: 'SUBMITTED' }, include: { attempts: { orderBy: { createdAt: 'desc' }, take: 1 } } });
      await tx.outbox.create({ data: { requestId } });
      return updated;
    });
  }
  async function review(paymentId, approve, operator, note = '') {
    if (!operator?.trim()) throw new HttpError(400, 'Operator is required');
    return prisma.$transaction(async tx => {
      const initial = await tx.payment.findUnique({ where: { id: paymentId } });
      if (!initial) throw new HttpError(404, 'Payment not found');
      await lockRequest(tx, initial.requestId);
      const payment = await tx.payment.findUnique({ where: { id: paymentId }, include: { attempts: { where: { status: 'SUBMITTED' }, orderBy: { createdAt: 'desc' }, take: 1 }, request: true } });
      if (payment.status !== 'SUBMITTED' || !payment.attempts[0] || payment.request.status === 'CANCELLED' || isRequestExpired(payment.request)) throw new HttpError(409, 'Payment is not awaiting review');
      await tx.paymentAttempt.update({ where: { id: payment.attempts[0].id }, data: { status: approve ? 'APPROVED' : 'REJECTED', reviewedBy: operator.trim(), reviewNote: note.slice(0, 1000), reviewedAt: new Date() } });
      const updated = await tx.payment.update({ where: { id: paymentId }, data: { status: approve ? 'VERIFIED' : 'REJECTED', verifiedAt: approve ? new Date() : null } });
      await settleEarning(tx, payment.requestId);
      await tx.outbox.create({ data: { requestId: payment.requestId } });
      return updated;
    });
  }
  return { getOrCreate, submit, review };
}
module.exports = { createPayments, splitAmount, lockRequest, settleEarning };
