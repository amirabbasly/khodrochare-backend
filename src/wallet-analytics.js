// Daily cumulative values are computed from the complete ledger, never the 50-row preview.
async function walletAnalytics(db,userId){
 const [days,income,pending,count]=await Promise.all([
  db.$queryRaw`WITH movements AS (
   SELECT "createdAt", "amountToman"::bigint AS amount FROM "WalletEntry" WHERE "userId"=${userId} AND mode='live'
   UNION ALL SELECT e."createdAt",e."amountToman"::bigint FROM "DriverEarning" e JOIN "Payment" p ON p.id=e."paymentId" WHERE e."driverId"=${userId} AND p.method<>'CASH'
   UNION ALL SELECT "createdAt",-"amountToman"::bigint FROM "WalletDebit" WHERE "userId"=${userId}
  ), daily AS (SELECT ("createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Tehran')::date AS day,SUM(amount) AS amount FROM movements GROUP BY 1), running AS (SELECT day,SUM(amount) OVER(ORDER BY day) AS balance FROM daily)
  SELECT day::text AS day,balance::text AS balance FROM running ORDER BY day DESC LIMIT 366`,
  db.driverEarning.aggregate({where:{driverId:userId},_sum:{amountToman:true}}),
  db.walletWithdrawal.aggregate({where:{userId,status:'PENDING'},_sum:{amountToman:true}}),
  db.$queryRaw`SELECT COUNT(*)::int AS count FROM (SELECT id FROM "WalletEntry" WHERE "userId"=${userId} AND mode='live' UNION ALL SELECT id FROM "WalletDebit" WHERE "userId"=${userId} UNION ALL SELECT e.id FROM "DriverEarning" e JOIN "Payment" p ON p.id=e."paymentId" WHERE e."driverId"=${userId} AND p.method<>'CASH') t`,
 ]);
 return {totalIncomeToman:income._sum.amountToman||0,pendingWithdrawalToman:pending._sum.amountToman||0,transactionCount:count[0].count,balanceTrend:days.reverse().map(row=>({date:row.day,valueToman:Number(row.balance)}))};
}
module.exports={walletAnalytics};
