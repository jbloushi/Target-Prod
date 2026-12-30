const { prisma } = require('../config/database');
const { Decimal } = require('decimal.js');
const generalLedgerService = require('./generalLedger.service');

Decimal.set({ precision: 20, rounding: Decimal.ROUND_HALF_UP });

const BASE_CURRENCY = 'KWD';
const HOLDING_LIMIT_KWD = 500;
const ALLOWED_ENTRY_TYPES = ['DEBIT', 'CREDIT'];
const ALLOWED_RESOLUTIONS = [
  'EXACT',
  'PARTIAL_FLOAT_RETAINED',
  'DRIVER_RECEIVABLE_1160',
  'EXPENSE_WRITEOFF_6050'
];

const roundDec = (val) => {
  if (val instanceof Decimal) return val;
  return new Decimal(val || 0);
};

const toApiAmount = (val) => Number(roundDec(val).toFixed(3));

const makeError = (message, statusCode = 400, code = 'DRIVER_VAULT_ERROR') => {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
};

/**
 * Append-only sub-ledger entry for a driver's physical cash custody vault (GL 1020).
 */
const recordVaultEntry = async (
  {
    driverId,
    entryType,
    sourceType,
    amount,
    currency = BASE_CURRENCY,
    shipmentId = null,
    deliveryRunId = null,
    handoverBatchId = null,
    journalEntryId = null,
    notes = null,
    createdById = null
  },
  tx = prisma
) => {
  if (!driverId) throw makeError('driverId is required', 400);

  const normalizedType = String(entryType || '').trim().toUpperCase();
  if (!ALLOWED_ENTRY_TYPES.includes(normalizedType)) {
    throw makeError(`entryType must be one of: ${ALLOWED_ENTRY_TYPES.join(', ')}`, 400);
  }

  if (!sourceType) throw makeError('sourceType is required', 400);

  const decAmount = roundDec(amount);
  if (decAmount.lte(0)) {
    throw makeError('Vault entry amount must be greater than zero', 400);
  }

  const latest = await tx.driverVaultEntry.findFirst({
    where: { driverId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { runningBalance: true }
  });

  const prevBalance = roundDec(latest?.runningBalance || 0);
  const nextBalance =
    normalizedType === 'DEBIT'
      ? prevBalance.plus(decAmount)
      : prevBalance.minus(decAmount);

  return await tx.driverVaultEntry.create({
    data: {
      driverId,
      shipmentId: shipmentId || null,
      deliveryRunId: deliveryRunId || null,
      handoverBatchId: handoverBatchId || null,
      journalEntryId: journalEntryId || null,
      entryType: normalizedType,
      sourceType: String(sourceType).trim().toUpperCase(),
      amount: decAmount.toFixed(3),
      runningBalance: nextBalance.toFixed(3),
      currency: currency || BASE_CURRENCY,
      notes: notes || null,
      createdById: createdById || null
    }
  });
};

/**
 * Compute per-driver vault summary: physical cash in custody, pending bags,
 * KNET/WAMD slip totals, 1160 shortage balance, 500 KWD ceiling status, and open items.
 */
const buildSingleDriverSummary = async (driver, organizationId = null) => {
  const driverId = driver.id;

  const [latestEntry, pendingBatches, shortageLines, openShipments, pickupEntries] =
    await Promise.all([
      prisma.driverVaultEntry.findFirst({
        where: { driverId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { runningBalance: true, createdAt: true }
      }),
      prisma.codHandoverBatch.findMany({
        where: { driverId, status: 'PENDING_CASHIER' },
        orderBy: { requestedAt: 'desc' }
      }),
      prisma.journalEntryLine.findMany({
        where: {
          driverId,
          account: { code: '1160' },
          journalEntry: { status: 'POSTED' }
        },
        select: { baseDebit: true, baseCredit: true }
      }),
      prisma.shipment.findMany({
        where: {
          assignedDriverId: driverId,
          codAmount: { gt: 0 },
          status: 'delivered',
          codStatus: { in: ['COLLECTED', 'PENDING_REMITTANCE'] },
          ...(organizationId && organizationId !== 'none' ? { organizationId } : {})
        },
        select: {
          id: true,
          trackingNumber: true,
          codAmount: true,
          codCurrency: true,
          codStatus: true,
          deliveredAt: true,
          updatedAt: true
        },
        orderBy: { updatedAt: 'desc' }
      }),
      prisma.driverVaultEntry.findMany({
        where: {
          driverId,
          sourceType: 'PICKUP_FREIGHT_CASH'
        },
        take: 25,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          shipmentId: true,
          amount: true,
          currency: true,
          notes: true,
          createdAt: true
        }
      })
    ]);

  const physicalCashDec = roundDec(latestEntry?.runningBalance || 0);
  let pendingBagDec = new Decimal(0);
  let knetSlipTotalDec = new Decimal(0);
  let knetSlipCount = 0;

  for (const b of pendingBatches) {
    pendingBagDec = pendingBagDec.plus(roundDec(b.declaredCashAmount));
    knetSlipTotalDec = knetSlipTotalDec.plus(roundDec(b.knetSlipTotal));
    knetSlipCount += Number(b.knetSlipCount || 0);
  }

  let shortageDec = new Decimal(0);
  for (const l of shortageLines) {
    shortageDec = shortageDec.plus(roundDec(l.baseDebit)).minus(roundDec(l.baseCredit));
  }

  const physicalCashInCustody = toApiAmount(physicalCashDec);
  const isLimitExceeded = physicalCashInCustody >= HOLDING_LIMIT_KWD;
  const remainingCeilingKwd = Number(Math.max(0, HOLDING_LIMIT_KWD - physicalCashInCustody).toFixed(3));

  return {
    driver: {
      id: driver.id,
      name: driver.name,
      phone: driver.phone || null,
      email: driver.email || null
    },
    currency: BASE_CURRENCY,
    physicalCashInCustody,
    pendingBagTotal: toApiAmount(pendingBagDec),
    pendingBagCount: pendingBatches.length,
    pendingBatches,
    knetSlipTotal: toApiAmount(knetSlipTotalDec),
    knetSlipCount,
    shortageBalance1160: toApiAmount(shortageDec),
    holdingLimitKwd: HOLDING_LIMIT_KWD,
    isLimitExceeded,
    remainingCeilingKwd,
    openShipments,
    openPickupCollections: pickupEntries,
    lastVaultActivityAt: latestEntry?.createdAt || null
  };
};

const formatDriverSummary = ({
  driver,
  physicalCashDec,
  pendingBatches,
  shortageDec,
  openShipments,
  pickupEntries,
  lastVaultActivityAt
}) => {
  let pendingBagDec = new Decimal(0);
  let knetSlipTotalDec = new Decimal(0);
  let knetSlipCount = 0;

  for (const b of pendingBatches) {
    pendingBagDec = pendingBagDec.plus(roundDec(b.declaredCashAmount));
    knetSlipTotalDec = knetSlipTotalDec.plus(roundDec(b.knetSlipTotal));
    knetSlipCount += Number(b.knetSlipCount || 0);
  }

  const physicalCashInCustody = toApiAmount(physicalCashDec);
  const isLimitExceeded = physicalCashInCustody >= HOLDING_LIMIT_KWD;
  const remainingCeilingKwd = Number(Math.max(0, HOLDING_LIMIT_KWD - physicalCashInCustody).toFixed(3));

  return {
    driver: {
      id: driver.id,
      name: driver.name,
      phone: driver.phone || null,
      email: driver.email || null
    },
    currency: BASE_CURRENCY,
    physicalCashInCustody,
    pendingBagTotal: toApiAmount(pendingBagDec),
    pendingBagCount: pendingBatches.length,
    pendingBatches,
    knetSlipTotal: toApiAmount(knetSlipTotalDec),
    knetSlipCount,
    shortageBalance1160: toApiAmount(shortageDec),
    holdingLimitKwd: HOLDING_LIMIT_KWD,
    isLimitExceeded,
    remainingCeilingKwd,
    openShipments,
    openPickupCollections: pickupEntries,
    lastVaultActivityAt: lastVaultActivityAt || null
  };
};

const buildBatchedDriverSummaries = async (drivers, organizationId = null) => {
  if (!drivers.length) return [];
  const driverIds = drivers.map((d) => d.id);

  const [vaultAggs, pendingBatches, shortageAggs, openShipments, pickupEntries] =
    await Promise.all([
      prisma.driverVaultEntry.groupBy({
        by: ['driverId', 'entryType'],
        where: { driverId: { in: driverIds } },
        _sum: { amount: true },
        _max: { createdAt: true }
      }),
      prisma.codHandoverBatch.findMany({
        where: { driverId: { in: driverIds }, status: 'PENDING_CASHIER' },
        orderBy: { requestedAt: 'desc' }
      }),
      prisma.journalEntryLine.groupBy({
        by: ['driverId'],
        where: {
          driverId: { in: driverIds },
          account: { code: '1160' },
          journalEntry: { status: 'POSTED' }
        },
        _sum: { baseDebit: true, baseCredit: true }
      }),
      prisma.shipment.findMany({
        where: {
          assignedDriverId: { in: driverIds },
          codAmount: { gt: 0 },
          status: 'delivered',
          codStatus: { in: ['COLLECTED', 'PENDING_REMITTANCE'] },
          ...(organizationId && organizationId !== 'none' ? { organizationId } : {})
        },
        select: {
          id: true,
          assignedDriverId: true,
          trackingNumber: true,
          codAmount: true,
          codCurrency: true,
          codStatus: true,
          deliveredAt: true,
          updatedAt: true
        },
        orderBy: { updatedAt: 'desc' }
      }),
      prisma.driverVaultEntry.findMany({
        where: {
          driverId: { in: driverIds },
          sourceType: 'PICKUP_FREIGHT_CASH'
        },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          driverId: true,
          shipmentId: true,
          amount: true,
          currency: true,
          notes: true,
          createdAt: true
        }
      })
    ]);

  const cashByDriver = new Map();
  const lastActivityByDriver = new Map();
  for (const row of vaultAggs) {
    const prev = cashByDriver.get(row.driverId) || new Decimal(0);
    const sumAmt = roundDec(row._sum?.amount || 0);
    cashByDriver.set(
      row.driverId,
      row.entryType === 'DEBIT' ? prev.plus(sumAmt) : prev.minus(sumAmt)
    );
    const rowMax = row._max?.createdAt ? new Date(row._max.createdAt) : null;
    const prevMax = lastActivityByDriver.get(row.driverId);
    if (rowMax && (!prevMax || rowMax > prevMax)) {
      lastActivityByDriver.set(row.driverId, rowMax);
    }
  }

  const pendingByDriver = new Map();
  for (const b of pendingBatches) {
    if (!pendingByDriver.has(b.driverId)) pendingByDriver.set(b.driverId, []);
    pendingByDriver.get(b.driverId).push(b);
  }

  const shortageByDriver = new Map();
  for (const s of shortageAggs) {
    const net = roundDec(s._sum?.baseDebit || 0).minus(roundDec(s._sum?.baseCredit || 0));
    shortageByDriver.set(s.driverId, net);
  }

  const shipmentsByDriver = new Map();
  for (const sh of openShipments) {
    const dId = sh.assignedDriverId;
    if (!shipmentsByDriver.has(dId)) shipmentsByDriver.set(dId, []);
    const { assignedDriverId: _unused, ...rest } = sh;
    shipmentsByDriver.get(dId).push(rest);
  }

  const pickupsByDriver = new Map();
  for (const p of pickupEntries) {
    if (!pickupsByDriver.has(p.driverId)) pickupsByDriver.set(p.driverId, []);
    const bucket = pickupsByDriver.get(p.driverId);
    if (bucket.length < 25) {
      const { driverId: _unused, ...rest } = p;
      bucket.push(rest);
    }
  }

  return drivers.map((driver) =>
    formatDriverSummary({
      driver,
      physicalCashDec: cashByDriver.get(driver.id) || new Decimal(0),
      pendingBatches: pendingByDriver.get(driver.id) || [],
      shortageDec: shortageByDriver.get(driver.id) || new Decimal(0),
      openShipments: shipmentsByDriver.get(driver.id) || [],
      pickupEntries: pickupsByDriver.get(driver.id) || [],
      lastVaultActivityAt: lastActivityByDriver.get(driver.id) || null
    })
  );
};

const getDriverVaultSummary = async ({ driverId, organizationId } = {}) => {
  if (driverId) {
    const driver = await prisma.user.findUnique({
      where: { id: driverId },
      select: { id: true, name: true, phone: true, email: true }
    });
    if (!driver) throw makeError('Driver not found', 404);
    return await buildSingleDriverSummary(driver, organizationId);
  }

  const drivers = await prisma.user.findMany({
    where: {
      role: 'driver',
      active: true,
      ...(organizationId && organizationId !== 'none' ? { organizationId } : {})
    },
    select: { id: true, name: true, phone: true, email: true },
    orderBy: { name: 'asc' }
  });

  const summaries = await buildBatchedDriverSummaries(drivers, organizationId);

  const totals = summaries.reduce(
    (acc, s) => ({
      totalPhysicalCash: Number((acc.totalPhysicalCash + s.physicalCashInCustody).toFixed(3)),
      totalPendingBags: Number((acc.totalPendingBags + s.pendingBagTotal).toFixed(3)),
      totalKnetSlips: Number((acc.totalKnetSlips + s.knetSlipTotal).toFixed(3)),
      totalShortages: Number((acc.totalShortages + s.shortageBalance1160).toFixed(3)),
      driversOverLimit: acc.driversOverLimit + (s.isLimitExceeded ? 1 : 0)
    }),
    {
      totalPhysicalCash: 0,
      totalPendingBags: 0,
      totalKnetSlips: 0,
      totalShortages: 0,
      driversOverLimit: 0
    }
  );

  return { drivers: summaries, totals };
};

/**
 * Paginated chronological DriverVaultEntry ledger for a specific driver.
 */
const getDriverVaultLedger = async ({ driverId, limit = 50, page = 1 }) => {
  if (!driverId) throw makeError('driverId is required', 400);

  const take = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const currentPage = Math.max(Number(page) || 1, 1);
  const skip = (currentPage - 1) * take;

  const [entries, total] = await Promise.all([
    prisma.driverVaultEntry.findMany({
      where: { driverId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take,
      skip,
      include: {
        shipment: {
          select: { id: true, trackingNumber: true, status: true, codAmount: true }
        },
        deliveryRun: {
          select: { id: true, runNumber: true }
        },
        handoverBatch: {
          select: { id: true, batchNumber: true, status: true }
        },
        journalEntry: {
          select: { id: true, entryNumber: true }
        }
      }
    }),
    prisma.driverVaultEntry.count({ where: { driverId } })
  ]);

  return {
    driverId,
    entries,
    pagination: {
      page: currentPage,
      limit: take,
      total,
      totalPages: Math.max(1, Math.ceil(total / take))
    }
  };
};

/**
 * Persists a CodHandoverBatch with status PENDING_CASHIER and locks selected
 * shipments as PENDING_REMITTANCE so they cannot be double-submitted.
 */
const requestHandoverBatch = async ({
  driverId,
  declaredCashAmount,
  shipmentIds = [],
  deliveryRunId = null,
  bagReference = null,
  notes = null,
  requestedById = null,
  knetSlipTotal = 0,
  knetSlipCount = 0
}) => {
  if (!driverId) throw makeError('driverId is required', 400);

  const declaredDec = roundDec(declaredCashAmount);
  if (declaredDec.lt(0)) {
    throw makeError('declaredCashAmount cannot be negative', 400);
  }

  return await prisma.$transaction(async (tx) => {
    let targetShipments = [];
    if (Array.isArray(shipmentIds) && shipmentIds.length > 0) {
      targetShipments = await tx.shipment.findMany({
        where: { id: { in: shipmentIds } },
        select: { id: true, codAmount: true, codStatus: true, trackingNumber: true }
      });
    } else if (deliveryRunId) {
      targetShipments = await tx.shipment.findMany({
        where: {
          deliveryRunId,
          assignedDriverId: driverId,
          codAmount: { gt: 0 },
          status: 'delivered',
          codStatus: 'COLLECTED'
        },
        select: { id: true, codAmount: true, codStatus: true, trackingNumber: true }
      });
    }

    const alreadyRemitted = targetShipments.filter((s) => s.codStatus === 'REMITTED');
    if (alreadyRemitted.length > 0) {
      throw makeError(
        `Shipments already remitted: ${alreadyRemitted.map((s) => s.trackingNumber).join(', ')}`,
        409
      );
    }

    let expectedDec = new Decimal(0);
    if (targetShipments.length > 0) {
      for (const s of targetShipments) {
        expectedDec = expectedDec.plus(roundDec(s.codAmount || 0));
      }
    } else {
      const latestEntry = await tx.driverVaultEntry.findFirst({
        where: { driverId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { runningBalance: true }
      });
      expectedDec = latestEntry ? roundDec(latestEntry.runningBalance) : declaredDec;
      if (expectedDec.lte(0)) expectedDec = declaredDec;
    }

    const now = new Date();
    const yyyymmdd = now.toISOString().slice(0, 10).replace(/-/g, '');
    const batchNumber =
      bagReference || `BAG-${yyyymmdd}-${Date.now().toString().slice(-4)}`;

    const resolvedIds = targetShipments.map((s) => s.id);

    const batch = await tx.codHandoverBatch.create({
      data: {
        batchNumber,
        driverId,
        deliveryRunId: deliveryRunId || null,
        status: 'PENDING_CASHIER',
        expectedCashAmount: expectedDec.toFixed(3),
        declaredCashAmount: declaredDec.toFixed(3),
        knetSlipTotal: roundDec(knetSlipTotal).toFixed(3),
        knetSlipCount: Number(knetSlipCount || 0),
        shipmentIds: resolvedIds,
        notes: notes || null,
        requestedById: requestedById || driverId
      }
    });

    if (resolvedIds.length > 0) {
      await tx.shipment.updateMany({
        where: { id: { in: resolvedIds } },
        data: { codStatus: 'PENDING_REMITTANCE' }
      });
    }

    return batch;
  });
};

/**
 * Cashier physical count verification for a CodHandoverBatch.
 * Supports EXACT, PARTIAL_FLOAT_RETAINED, DRIVER_RECEIVABLE_1160 (default for shortages),
 * and EXPENSE_WRITEOFF_6050. Posts GL + DriverVaultEntry atomically.
 */
const verifyHandoverBatch = async ({
  batchId,
  driverId = null,
  verifiedCashAmount,
  resolutionType = null,
  notes = null,
  verifiedById
}) => {
  if (!batchId) throw makeError('batchId is required', 400);

  const verifiedDec = roundDec(verifiedCashAmount);
  if (verifiedDec.lt(0)) {
    throw makeError('verifiedCashAmount cannot be negative', 400);
  }

  if (resolutionType && !ALLOWED_RESOLUTIONS.includes(String(resolutionType).toUpperCase())) {
    throw makeError(
      `resolutionType must be one of: ${ALLOWED_RESOLUTIONS.join(', ')}`,
      400
    );
  }

  return await prisma.$transaction(async (tx) => {
    const batch = await tx.codHandoverBatch.findUnique({
      where: { id: batchId },
      include: {
        driver: { select: { id: true, name: true } }
      }
    });

    if (!batch) throw makeError('CodHandoverBatch not found', 404);
    if (driverId && batch.driverId !== driverId) {
      throw makeError('Batch does not belong to the specified driver', 403);
    }
    if (batch.status !== 'PENDING_CASHIER') {
      throw makeError(`Batch ${batch.batchNumber} is already ${batch.status}`, 409);
    }

    const expectedDec = roundDec(batch.expectedCashAmount);
    const varianceDec = verifiedDec.minus(expectedDec);

    let effectiveResolution = resolutionType
      ? String(resolutionType).toUpperCase()
      : null;

    if (!effectiveResolution) {
      if (varianceDec.eq(0) || varianceDec.gt(0)) {
        effectiveResolution = 'EXACT';
      } else {
        effectiveResolution = 'DRIVER_RECEIVABLE_1160';
      }
    }

    const shipmentIds = Array.isArray(batch.shipmentIds) ? batch.shipmentIds : [];

    const journalEntry = await generalLedgerService.postDriverVaultHandoverEntry(
      {
        driverId: batch.driverId,
        driverName: batch.driver?.name,
        batchId: batch.id,
        batchNumber: batch.batchNumber,
        expectedCashAmount: expectedDec,
        verifiedCashAmount: verifiedDec,
        resolutionType: effectiveResolution,
        shipmentIds,
        verifiedById
      },
      tx
    );

    const vaultEntries = [];

    if (effectiveResolution === 'PARTIAL_FLOAT_RETAINED') {
      if (verifiedDec.gt(0)) {
        vaultEntries.push(
          await recordVaultEntry(
            {
              driverId: batch.driverId,
              entryType: 'CREDIT',
              sourceType: 'HANDOVER_VERIFIED',
              amount: verifiedDec,
              deliveryRunId: batch.deliveryRunId,
              handoverBatchId: batch.id,
              journalEntryId: journalEntry?.id || null,
              notes: notes || `Partial handover verified (${batch.batchNumber})`,
              createdById: verifiedById
            },
            tx
          )
        );
      }
    } else if (varianceDec.lt(0)) {
      const shortageDec = expectedDec.minus(verifiedDec);
      if (verifiedDec.gt(0)) {
        vaultEntries.push(
          await recordVaultEntry(
            {
              driverId: batch.driverId,
              entryType: 'CREDIT',
              sourceType: 'HANDOVER_VERIFIED',
              amount: verifiedDec,
              deliveryRunId: batch.deliveryRunId,
              handoverBatchId: batch.id,
              journalEntryId: journalEntry?.id || null,
              notes: `Counted cash verified (${batch.batchNumber})`,
              createdById: verifiedById
            },
            tx
          )
        );
      }
      vaultEntries.push(
        await recordVaultEntry(
          {
            driverId: batch.driverId,
            entryType: 'CREDIT',
            sourceType: 'SHORTAGE_TRANSFERRED',
            amount: shortageDec,
            deliveryRunId: batch.deliveryRunId,
            handoverBatchId: batch.id,
            journalEntryId: journalEntry?.id || null,
            notes: `Shortage transferred (${effectiveResolution}) on ${batch.batchNumber}`,
            createdById: verifiedById
          },
          tx
        )
      );
    } else {
      // EXACT or overage: clear expected amount from 1020 vault
      const clearAmount = varianceDec.gt(0) ? expectedDec : verifiedDec;
      if (clearAmount.gt(0)) {
        vaultEntries.push(
          await recordVaultEntry(
            {
              driverId: batch.driverId,
              entryType: 'CREDIT',
              sourceType: 'HANDOVER_VERIFIED',
              amount: clearAmount,
              deliveryRunId: batch.deliveryRunId,
              handoverBatchId: batch.id,
              journalEntryId: journalEntry?.id || null,
              notes: notes || `Handover verified (${batch.batchNumber})`,
              createdById: verifiedById
            },
            tx
          )
        );
      }
    }

    const nextStatus = varianceDec.eq(0) ? 'VERIFIED' : 'VERIFIED_WITH_VARIANCE';

    const updatedBatch = await tx.codHandoverBatch.update({
      where: { id: batch.id },
      data: {
        status: nextStatus,
        verifiedCashAmount: verifiedDec.toFixed(3),
        varianceAmount: varianceDec.toFixed(3),
        resolutionType: effectiveResolution,
        verifiedById: verifiedById || null,
        verifiedAt: new Date(),
        journalEntryId: journalEntry?.id || null,
        notes: notes || batch.notes
      }
    });

    if (shipmentIds.length > 0 && effectiveResolution !== 'PARTIAL_FLOAT_RETAINED') {
      await tx.shipment.updateMany({
        where: { id: { in: shipmentIds } },
        data: { codStatus: 'REMITTED' }
      });
    }

    return {
      batch: updatedBatch,
      journalEntry,
      vaultEntries
    };
  });
};

/**
 * Records a driver shortage repayment against GL 1160.
 */
const repayDriverShortage = async ({
  driverId,
  amount,
  method = 'CASH',
  reference = null,
  notes = null,
  receivedById = null
}) => {
  if (!driverId) throw makeError('driverId is required', 400);

  const decAmount = roundDec(amount);
  if (decAmount.lte(0)) {
    throw makeError('Repayment amount must be greater than zero', 400);
  }

  return await prisma.$transaction(async (tx) => {
    const driver = await tx.user.findUnique({
      where: { id: driverId },
      select: { id: true, name: true }
    });
    if (!driver) throw makeError('Driver not found', 404);

    const journalEntry = await generalLedgerService.postDriverShortageRepaymentEntry(
      {
        driverId,
        driverName: driver.name,
        amount: decAmount,
        method,
        reference,
        notes,
        receivedById
      },
      tx
    );

    return {
      driverId,
      driverName: driver.name,
      amount: toApiAmount(decAmount),
      method: String(method || 'CASH').trim().toUpperCase(),
      reference,
      journalEntry
    };
  });
};

module.exports = {
  HOLDING_LIMIT_KWD,
  recordVaultEntry,
  getDriverVaultSummary,
  getDriverVaultLedger,
  requestHandoverBatch,
  verifyHandoverBatch,
  repayDriverShortage
};
