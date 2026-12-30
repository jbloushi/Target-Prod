const { prisma } = require('../config/database');
const { Decimal } = require('decimal.js');
const logger = require('../utils/logger');

Decimal.set({ precision: 20, rounding: Decimal.ROUND_HALF_UP });

const BASE_CURRENCY = 'KWD';

const roundDec = (val, dec = 4) => {
  if (val instanceof Decimal) return val;
  return new Decimal(val || 0);
};

const toApiAmount = (decimalValue) => {
  return Number(roundDec(decimalValue).toFixed(3));
};

/**
 * Validates that an accounting period exists and is open for the given date.
 */
const getOrCreateOpenPeriod = async (date = new Date(), txClient = prisma) => {
  const d = new Date(date);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const periodName = `${year}-${month}`;

  let period = await txClient.accountingPeriod.findUnique({
    where: { name: periodName }
  });

  if (!period) {
    const startDate = new Date(year, d.getMonth(), 1);
    const endDate = new Date(year, d.getMonth() + 1, 0, 23, 59, 59);
    period = await txClient.accountingPeriod.create({
      data: {
        name: periodName,
        startDate,
        endDate,
        isClosed: false
      }
    });
  }

  if (period.isClosed) {
    const error = new Error(`Accounting period "${periodName}" is closed. Cannot post transactions to closed periods.`);
    error.statusCode = 400;
    error.code = 'PERIOD_CLOSED';
    throw error;
  }

  return period;
};

/**
 * Core Double-Entry Poster.
 * Strictly enforces SUM(Debits) == SUM(Credits) in Base Currency (KWD).
 */
const postJournalEntry = async (entryData, txClient = prisma) => {
  const {
    entryNumber,
    date = new Date(),
    reference,
    sourceType = 'MANUAL',
    sourceId,
    notes,
    status = 'POSTED',
    createdById,
    approvedById,
    lines = []
  } = entryData;

  // Idempotency: Deduplicate on (sourceType, sourceId)
  if (sourceType && sourceId) {
    const client = txClient || prisma;
    const existing = await (client.journalEntry?.findFirst
      ? client.journalEntry.findFirst({
          where: {
            sourceType,
            sourceId: String(sourceId)
          },
          include: {
            lines: {
              include: {
                account: true
              }
            }
          }
        })
      : null);

    if (existing) {
      logger.info(`[GL] Idempotency match: Reusing existing Journal Entry ${existing.entryNumber} for ${sourceType}:${sourceId}`);
      return existing;
    }
  }

  if (!lines || lines.length < 2) {
    const error = new Error('Journal Entry must contain at least two balancing lines (Double-Entry).');
    error.statusCode = 400;
    error.code = 'INVALID_JOURNAL_LINES';
    throw error;
  }

  // Ensure period is open
  const period = await getOrCreateOpenPeriod(date, txClient);

  // Validate and resolve lines
  let sumBaseDebit = new Decimal(0);
  let sumBaseCredit = new Decimal(0);
  const resolvedLines = [];

  for (const line of lines) {
    let account = null;
    if (line.accountId) {
      account = await txClient.account.findUnique({ where: { id: line.accountId } });
    } else if (line.accountCode) {
      account = await txClient.account.findUnique({ where: { code: line.accountCode } });
    }

    if (!account && line.accountCode === '6050' && typeof txClient.account.create === 'function') {
      account = await txClient.account.create({
        data: {
          code: '6050',
          name: 'Cash Over & Short Variance',
          type: 'EXPENSE',
          subType: 'EXPENSE',
          currency: BASE_CURRENCY,
          isSystem: true,
          isActive: true,
          description: 'Driver COD cash count overage/shortage variance at hub vault settlement'
        }
      });
    }

    if (!account && line.accountCode === '1160' && typeof txClient.account.create === 'function') {
      account = await txClient.account.create({
        data: {
          code: '1160',
          name: 'Driver Cash Shortages & Advances',
          type: 'ASSET',
          subType: 'AR',
          currency: BASE_CURRENCY,
          isSystem: true,
          isActive: true,
          description: 'Unresolved driver COD cash shortages and advances owed back to the company'
        }
      });
    }

    if (!account) {
      const error = new Error(`Account "${line.accountCode || line.accountId}" does not exist in Chart of Accounts.`);
      error.statusCode = 404;
      error.code = 'ACCOUNT_NOT_FOUND';
      throw error;
    }

    const cur = line.currency || account.currency || BASE_CURRENCY;
    const rate = roundDec(line.exchangeRate || 1.0);
    const debit = roundDec(line.debit || 0);
    const credit = roundDec(line.credit || 0);

    if (debit.lt(0) || credit.lt(0)) {
      const error = new Error('Debit and credit amounts cannot be negative.');
      error.statusCode = 400;
      throw error;
    }

    if (debit.gt(0) && credit.gt(0)) {
      const error = new Error('A single journal line cannot have both debit and credit amounts.');
      error.statusCode = 400;
      throw error;
    }

    const baseDebit = cur === BASE_CURRENCY ? debit : debit.times(rate);
    const baseCredit = cur === BASE_CURRENCY ? credit : credit.times(rate);

    sumBaseDebit = sumBaseDebit.plus(baseDebit);
    sumBaseCredit = sumBaseCredit.plus(baseCredit);

    let lineOrgId = line.organizationId || null;
    // Corporate Accounts: Carrier AP (2010) and Cash/Bank (1010) belong to Target Logistics corporate, not client merchants
    if (account.code === '2010' || account.code === '1010' || line.accountCode === '2010' || line.accountCode === '1010') {
      lineOrgId = null;
    }

    resolvedLines.push({
      accountId: account.id,
      accountCode: account.code,
      accountType: account.type,
      organizationId: lineOrgId,
      shipmentId: line.shipmentId || null,
      driverId: line.driverId || null,
      debit,
      credit,
      currency: cur,
      exchangeRate: rate,
      baseDebit,
      baseCredit,
      memo: line.memo || notes || ''
    });
  }

  // STRICT INVARIANT: Sum(Debits) == Sum(Credits)
  const diff = sumBaseDebit.minus(sumBaseCredit).abs();
  if (diff.gt(0.001)) {
    const error = new Error(
      `Unbalanced Journal Entry: Total Base Debits (${sumBaseDebit.toFixed(3)}) do not equal Total Base Credits (${sumBaseCredit.toFixed(3)}). Difference: ${diff.toFixed(3)} KWD`
    );
    error.statusCode = 400;
    error.code = 'UNBALANCED_JOURNAL_ENTRY';
    throw error;
  }

  // Auto-generate entryNumber if not supplied
  const autoNumber = entryNumber || `JE-${period.name}-${Date.now().toString().slice(-6)}`;

  // Create Journal Entry & Lines
  const journalEntry = await txClient.journalEntry.create({
    data: {
      entryNumber: autoNumber,
      date: new Date(date),
      periodId: period.id,
      reference,
      sourceType,
      sourceId: sourceId ? String(sourceId) : null,
      notes,
      status,
      totalDebit: sumBaseDebit,
      totalCredit: sumBaseCredit,
      createdById: createdById || null,
      approvedById: approvedById || null,
      lines: {
        create: resolvedLines.map(l => ({
          accountId: l.accountId,
          organizationId: l.organizationId,
          shipmentId: l.shipmentId,
          driverId: l.driverId,
          debit: l.debit,
          credit: l.credit,
          currency: l.currency,
          exchangeRate: l.exchangeRate,
          baseDebit: l.baseDebit,
          baseCredit: l.baseCredit,
          memo: l.memo
        }))
      }
    },
    include: {
      lines: {
        include: {
          account: true
        }
      }
    }
  });

  // Update Account Balances in Chart of Accounts
  for (const l of resolvedLines) {
    // ASSET, COGS, EXPENSE normal balance is Debit (+Dr, -Cr)
    // LIABILITY, EQUITY, REVENUE normal balance is Credit (+Cr, -Dr)
    let netEffect = new Decimal(0);
    if (['ASSET', 'COGS', 'EXPENSE'].includes(l.accountType)) {
      netEffect = l.baseDebit.minus(l.baseCredit);
    } else {
      netEffect = l.baseCredit.minus(l.baseDebit);
    }

    await txClient.account.update({
      where: { id: l.accountId },
      data: {
        balance: {
          increment: netEffect
        }
      }
    });
  }

  logger.info(`[GL] Posted ${journalEntry.entryNumber} | ${sourceType} | Total: ${sumBaseDebit.toFixed(3)} KWD`);
  return journalEntry;
};

/**
 * Reverses a posted Journal Entry cleanly with an immutable audit trail.
 */
const reverseJournalEntry = async (journalEntryId, { reason, reversedBy }, txClient = prisma) => {
  const original = await txClient.journalEntry.findUnique({
    where: { id: journalEntryId },
    include: { lines: { include: { account: true } } }
  });

  if (!original) {
    const error = new Error('Journal Entry not found.');
    error.statusCode = 404;
    throw error;
  }

  if (original.status === 'VOID') {
    const error = new Error('Journal Entry is already voided/reversed.');
    error.statusCode = 400;
    throw error;
  }

  // Create mirrored reversal lines
  const reversalLines = original.lines.map(line => ({
    accountId: line.accountId,
    accountCode: line.account.code,
    organizationId: line.organizationId,
    shipmentId: line.shipmentId,
    driverId: line.driverId || null,
    debit: line.credit, // Invert
    credit: line.debit, // Invert
    currency: line.currency,
    exchangeRate: line.exchangeRate,
    memo: `Reversal of ${original.entryNumber}: ${reason || 'Correction'}`
  }));

  const reversalEntry = await postJournalEntry({
    entryNumber: `REV-${original.entryNumber}`,
    date: new Date(),
    reference: original.reference,
    sourceType: 'REVERSAL',
    sourceId: original.id,
    notes: `Reversal of ${original.entryNumber}. Reason: ${reason || 'Not specified'}`,
    createdById: reversedBy,
    approvedById: reversedBy,
    lines: reversalLines
  }, txClient);

  await txClient.journalEntry.update({
    where: { id: original.id },
    data: {
      status: 'VOID',
      reversalOfId: reversalEntry.id
    }
  });

  return reversalEntry;
};

/**
 * Generates the Trial Balance as of a given date.
 */
const getTrialBalance = async ({ asOfDate = new Date(), currency = BASE_CURRENCY }) => {
  const dateFilter = new Date(asOfDate);

  const [accounts, lineAggs] = await Promise.all([
    prisma.account.findMany({
      where: { isActive: true },
      orderBy: { code: 'asc' },
      select: {
        id: true,
        code: true,
        name: true,
        type: true,
        subType: true,
        currency: true
      }
    }),
    prisma.journalEntryLine.groupBy({
      by: ['accountId'],
      where: {
        journalEntry: {
          date: { lte: dateFilter },
          status: 'POSTED'
        }
      },
      _sum: {
        baseDebit: true,
        baseCredit: true
      }
    })
  ]);

  const totalsByAccountId = new Map(
    lineAggs.map(row => [row.accountId, row._sum || {}])
  );

  let totalDebits = new Decimal(0);
  let totalCredits = new Decimal(0);

  const rows = accounts.map(acc => {
    const sums = totalsByAccountId.get(acc.id);
    const accDebits = roundDec(sums?.baseDebit || 0);
    const accCredits = roundDec(sums?.baseCredit || 0);

    totalDebits = totalDebits.plus(accDebits);
    totalCredits = totalCredits.plus(accCredits);

    let netBalance = new Decimal(0);
    if (['ASSET', 'COGS', 'EXPENSE'].includes(acc.type)) {
      netBalance = accDebits.minus(accCredits);
    } else {
      netBalance = accCredits.minus(accDebits);
    }

    return {
      id: acc.id,
      code: acc.code,
      name: acc.name,
      type: acc.type,
      subType: acc.subType,
      currency: acc.currency,
      debits: toApiAmount(accDebits),
      credits: toApiAmount(accCredits),
      netBalance: toApiAmount(netBalance)
    };
  });

  const diff = totalDebits.minus(totalCredits).abs();
  const isBalanced = diff.lte(0.001);

  return {
    asOfDate: dateFilter.toISOString(),
    currency,
    isBalanced,
    totalDebits: toApiAmount(totalDebits),
    totalCredits: toApiAmount(totalCredits),
    difference: toApiAmount(diff),
    accounts: rows
  };
};

/**
 * Generates the Balance Sheet (Assets = Liabilities + Equity).
 */
const getBalanceSheet = async ({ asOfDate = new Date() }) => {
  const asOf = new Date(asOfDate);
  const [tb, incomeStmt] = await Promise.all([
    getTrialBalance({ asOfDate: asOf }),
    getIncomeStatement({
      fromDate: new Date(asOf.getFullYear(), 0, 1),
      toDate: asOf
    })
  ]);

  const assets = tb.accounts.filter(a => a.type === 'ASSET');
  const liabilities = tb.accounts.filter(a => a.type === 'LIABILITY');
  const equity = tb.accounts.filter(a => a.type === 'EQUITY');

  const totalAssets = assets.reduce((sum, a) => sum + a.netBalance, 0);
  const totalLiabilities = liabilities.reduce((sum, a) => sum + a.netBalance, 0);
  const totalEquityBase = equity.reduce((sum, a) => sum + a.netBalance, 0);

  // Current year retained earnings / net profit
  const currentPeriodProfit = incomeStmt.netIncome;
  const totalEquity = totalEquityBase + currentPeriodProfit;
  const totalLiabilitiesAndEquity = totalLiabilities + totalEquity;

  const diff = Math.abs(totalAssets - totalLiabilitiesAndEquity);
  const isBalanced = diff < 0.01;

  return {
    asOfDate: new Date(asOfDate).toISOString(),
    currency: BASE_CURRENCY,
    isBalanced,
    assets: {
      items: assets,
      total: Number(totalAssets.toFixed(3))
    },
    liabilities: {
      items: liabilities,
      total: Number(totalLiabilities.toFixed(3))
    },
    equity: {
      items: [
        ...equity,
        {
          code: '3099',
          name: 'Current Period Net Income (P&L)',
          type: 'EQUITY',
          subType: 'EQUITY',
          netBalance: currentPeriodProfit
        }
      ],
      total: Number(totalEquity.toFixed(3))
    },
    totalAssets: Number(totalAssets.toFixed(3)),
    totalLiabilitiesAndEquity: Number(totalLiabilitiesAndEquity.toFixed(3)),
    difference: Number(diff.toFixed(3))
  };
};

/**
 * Generates the Income Statement (Profit & Loss / P&L).
 */
const getIncomeStatement = async ({ fromDate = new Date(new Date().getFullYear(), new Date().getMonth(), 1), toDate = new Date() }) => {
  const from = new Date(fromDate);
  const to = new Date(toDate);

  const [accounts, lineAggs] = await Promise.all([
    prisma.account.findMany({
      where: {
        type: { in: ['REVENUE', 'COGS', 'EXPENSE'] },
        isActive: true
      },
      select: {
        id: true,
        code: true,
        name: true,
        type: true
      }
    }),
    prisma.journalEntryLine.groupBy({
      by: ['accountId'],
      where: {
        account: {
          type: { in: ['REVENUE', 'COGS', 'EXPENSE'] },
          isActive: true
        },
        journalEntry: {
          date: { gte: from, lte: to },
          status: 'POSTED'
        }
      },
      _sum: {
        baseDebit: true,
        baseCredit: true
      }
    })
  ]);

  const totalsByAccountId = new Map(
    lineAggs.map(row => [row.accountId, row._sum || {}])
  );

  const revenues = [];
  const cogs = [];
  const expenses = [];

  let totalRevenue = new Decimal(0);
  let totalCogs = new Decimal(0);
  let totalExpenses = new Decimal(0);

  accounts.forEach(acc => {
    const sums = totalsByAccountId.get(acc.id);
    const debits = roundDec(sums?.baseDebit || 0);
    const credits = roundDec(sums?.baseCredit || 0);

    let net = new Decimal(0);
    if (acc.type === 'REVENUE') {
      net = credits.minus(debits);
      totalRevenue = totalRevenue.plus(net);
      revenues.push({ code: acc.code, name: acc.name, amount: toApiAmount(net) });
    } else if (acc.type === 'COGS') {
      net = debits.minus(credits);
      totalCogs = totalCogs.plus(net);
      cogs.push({ code: acc.code, name: acc.name, amount: toApiAmount(net) });
    } else if (acc.type === 'EXPENSE') {
      net = debits.minus(credits);
      totalExpenses = totalExpenses.plus(net);
      expenses.push({ code: acc.code, name: acc.name, amount: toApiAmount(net) });
    }
  });

  const grossProfit = totalRevenue.minus(totalCogs);
  const grossMarginPercent = totalRevenue.gt(0)
    ? Number(grossProfit.dividedBy(totalRevenue).times(100).toFixed(1))
    : 0;

  const netIncome = grossProfit.minus(totalExpenses);

  return {
    period: {
      fromDate: from.toISOString(),
      toDate: to.toISOString()
    },
    currency: BASE_CURRENCY,
    revenue: {
      items: revenues,
      total: toApiAmount(totalRevenue)
    },
    costOfGoodsSold: {
      items: cogs,
      total: toApiAmount(totalCogs)
    },
    grossProfit: toApiAmount(grossProfit),
    grossMarginPercent,
    operatingExpenses: {
      items: expenses,
      total: toApiAmount(totalExpenses)
    },
    netIncome: toApiAmount(netIncome)
  };
};

/**
 * Itemized General Ledger drill-down for a single account.
 */
const getAccountLedger = async ({ accountCode, fromDate, toDate, page = 1, limit = 50 }) => {
  const account = await prisma.account.findUnique({
    where: { code: accountCode }
  });
  if (!account) {
    const error = new Error(`Account "${accountCode}" not found.`);
    error.statusCode = 404;
    throw error;
  }

  const where = {
    accountId: account.id,
    journalEntry: {
      status: 'POSTED'
    }
  };

  if (fromDate || toDate) {
    where.journalEntry.date = {};
    if (fromDate) where.journalEntry.date.gte = new Date(fromDate);
    if (toDate) where.journalEntry.date.lte = new Date(toDate);
  }

  const [lines, total] = await Promise.all([
    prisma.journalEntryLine.findMany({
      where,
      include: {
        journalEntry: {
          select: {
            entryNumber: true,
            date: true,
            reference: true,
            sourceType: true,
            notes: true
          }
        },
        organization: {
          select: { id: true, name: true }
        },
        shipment: {
          select: { id: true, trackingNumber: true }
        }
      },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit
    }),
    prisma.journalEntryLine.count({ where })
  ]);

  return {
    account: {
      id: account.id,
      code: account.code,
      name: account.name,
      type: account.type,
      currency: account.currency,
      currentBalance: toApiAmount(account.balance)
    },
    lines: lines.map(l => ({
      id: l.id,
      date: l.journalEntry.date,
      entryNumber: l.journalEntry.entryNumber,
      sourceType: l.journalEntry.sourceType,
      reference: l.journalEntry.reference,
      trackingNumber: l.shipment?.trackingNumber,
      organizationName: l.organization?.name,
      debit: toApiAmount(l.baseDebit),
      credit: toApiAmount(l.baseCredit),
      memo: l.memo
    })),
    pagination: {
      total,
      page,
      limit,
      pages: Math.ceil(total / limit)
    }
  };
};

/**
 * Lists Journal Entries with pagination & filter.
 */
const listJournalEntries = async ({ page = 1, limit = 20, sourceType, status, fromDate, toDate, search }) => {
  const where = {};
  if (sourceType) where.sourceType = sourceType;
  if (status) where.status = status;
  if (fromDate || toDate) {
    where.date = {};
    if (fromDate) where.date.gte = new Date(fromDate);
    if (toDate) where.date.lte = new Date(toDate);
  }
  const q = String(search || '').trim();
  if (q) {
    where.OR = [
      { entryNumber: { contains: q } },
      { reference: { contains: q } },
      { notes: { contains: q } }
    ];
  }

  const [items, total] = await Promise.all([
    prisma.journalEntry.findMany({
      where,
      include: {
        lines: {
          include: {
            account: { select: { code: true, name: true, type: true } },
            organization: { select: { name: true } }
          }
        },
        createdByUser: { select: { id: true, name: true } }
      },
      orderBy: { date: 'desc' },
      skip: (page - 1) * limit,
      take: limit
    }),
    prisma.journalEntry.count({ where })
  ]);

  return {
    items: items.map(e => ({
      id: e.id,
      entryNumber: e.entryNumber,
      date: e.date,
      reference: e.reference,
      sourceType: e.sourceType,
      status: e.status,
      notes: e.notes,
      totalAmount: toApiAmount(e.totalDebit),
      createdBy: e.createdByUser?.name || 'System',
      lines: e.lines.map(l => ({
        id: l.id,
        accountCode: l.account.code,
        accountName: l.account.name,
        accountType: l.account.type,
        orgName: l.organization?.name,
        debit: toApiAmount(l.baseDebit),
        credit: toApiAmount(l.baseCredit),
        memo: l.memo
      }))
    })),
    pagination: {
      total,
      page,
      limit,
      pages: Math.ceil(total / limit)
    }
  };
};

/**
 * Lists Chart of Accounts.
 */
const listAccounts = async ({ type, activeOnly = true } = {}) => {
  const where = {};
  if (type) where.type = type;
  if (activeOnly) where.isActive = true;
  return await prisma.account.findMany({
    where,
    orderBy: { code: 'asc' }
  });
};

/**
 * Creates a new custom Account in Chart of Accounts.
 */
const createAccount = async (data) => {
  return await prisma.account.create({
    data: {
      code: String(data.code).trim(),
      name: String(data.name).trim(),
      type: data.type,
      subType: data.subType || null,
      currency: data.currency || BASE_CURRENCY,
      description: data.description || null,
      isActive: true,
      isSystem: false
    }
  });
};

/**
 * Lists all accounting periods.
 */
const listAccountingPeriods = async () => {
  return await prisma.accountingPeriod.findMany({
    orderBy: { startDate: 'desc' }
  });
};

/**
 * Closes an accounting period (locks against modifications).
 */
const closeAccountingPeriod = async (periodId, closedById) => {
  const period = await prisma.accountingPeriod.findUnique({ where: { id: periodId } });
  if (!period) {
    const error = new Error('Accounting period not found.');
    error.statusCode = 404;
    throw error;
  }
  if (period.isClosed) {
    const error = new Error('Accounting period is already closed.');
    error.statusCode = 400;
    throw error;
  }
  return await prisma.accountingPeriod.update({
    where: { id: periodId },
    data: {
      isClosed: true,
      closedAt: new Date(),
      closedById: closedById || null
    }
  });
};

/**
 * Re-opens a closed accounting period (Admin only).
 */
const reopenAccountingPeriod = async (periodId) => {
  const period = await prisma.accountingPeriod.findUnique({ where: { id: periodId } });
  if (!period) {
    const error = new Error('Accounting period not found.');
    error.statusCode = 404;
    throw error;
  }
  return await prisma.accountingPeriod.update({
    where: { id: periodId },
    data: {
      isClosed: false,
      closedAt: null,
      closedById: null
    }
  });
};

/**
 * Operational Auto-Posting: Shipment Booking
 * Dr 1100 Accounts Receivable (Customer Price)
 * Cr 4010 International Freight Revenue / 4020 Domestic Last-Mile Revenue (Customer Price)
 * When real wholesale cost > 0 (and not INTERNAL):
 *   Dr 5010 DHL/Intl COGS / 5020 LogesTechs/OTE COGS (Accrued Wholesale Cost)
 *   Cr 2015 Accrued Carrier AP (Unbilled) (Accrued Wholesale Cost)
 */
const resolveRevenueAccountCode = (carrierCode, isDomestic = false) => {
  const normalized = String(carrierCode || '').toUpperCase();
  if (isDomestic || ['OTE', 'OTE_KW', 'LOGESTECHS', 'INTERNAL'].includes(normalized)) {
    return '4020';
  }
  return '4010';
};

const resolveCarrierCogsAccountCode = (carrierCode) => {
  const normalized = String(carrierCode || '').toUpperCase();
  if (['OTE', 'OTE_KW', 'LOGESTECHS'].includes(normalized)) {
    return '5020';
  }
  return '5010';
};

const postShipmentBookingEntry = async ({
  shipmentId,
  trackingNumber,
  organizationId,
  customerPrice = 0,
  carrierCost = 0,
  rateCardCost = null,
  carrierQuotedCost = null,
  carrierCode = 'INTERNAL',
  isDomestic = false,
  currency = BASE_CURRENCY,
  createdById
}, txClient = prisma) => {
  const custPrice = roundDec(customerPrice);
  const resolvedAccrued = carrierQuotedCost != null
    ? carrierQuotedCost
    : (rateCardCost != null ? rateCardCost : carrierCost);
  const costPrice = roundDec(resolvedAccrued || 0);
  const normalizedCarrier = String(carrierCode || 'INTERNAL').toUpperCase();
  const revenueAccountCode = resolveRevenueAccountCode(normalizedCarrier, isDomestic);
  const cogsAccountCode = resolveCarrierCogsAccountCode(normalizedCarrier);
  const lines = [];

  if (custPrice.gt(0)) {
    lines.push({
      accountCode: '1100', // Accounts Receivable
      organizationId,
      shipmentId,
      debit: custPrice,
      credit: 0,
      currency,
      memo: `AR for shipment ${trackingNumber}`
    });
    lines.push({
      accountCode: revenueAccountCode, // 4010 Intl or 4020 Domestic Revenue
      organizationId,
      shipmentId,
      debit: 0,
      credit: custPrice,
      currency,
      memo: `Freight revenue for ${trackingNumber}`
    });
  }

  if (costPrice.gt(0) && normalizedCarrier !== 'INTERNAL') {
    lines.push({
      accountCode: cogsAccountCode, // 5010 DHL/Intl or 5020 OTE/LogesTechs COGS
      organizationId,
      shipmentId,
      debit: costPrice,
      credit: 0,
      currency,
      memo: `Carrier wholesale expense for ${trackingNumber} (${normalizedCarrier})`
    });
    lines.push({
      accountCode: '2015', // Accrued Carrier AP (Unbilled)
      organizationId: null, // Carrier liabilities belong to Target Logistics corporate, not client merchant
      shipmentId,
      debit: 0,
      credit: costPrice,
      currency,
      memo: `Accrued carrier AP for ${trackingNumber} (${normalizedCarrier})`
    });
  }

  if (lines.length < 2) {
    return null; // Nothing to post (e.g. 0 price test)
  }

  return await postJournalEntry({
    entryNumber: `JE-SHP-${trackingNumber}-${Date.now().toString().slice(-4)}`,
    date: new Date(),
    reference: trackingNumber,
    sourceType: 'SHIPMENT_BOOKING',
    sourceId: shipmentId,
    notes: `Automated booking entry for AWB ${trackingNumber} (${carrierCode})`,
    createdById,
    lines
  }, txClient);
};

/**
 * Operational Auto-Posting: Customer Payment Receipt
 * Dr 1010 Bank / Safe Cash
 * Cr 1100 Accounts Receivable
 */
const postPaymentReceiptEntry = async ({
  paymentId,
  reference,
  organizationId,
  amount,
  currency = BASE_CURRENCY,
  bankAccountGlCode = '1010',
  createdById
}, txClient = prisma) => {
  const decAmount = roundDec(amount);
  if (decAmount.lte(0)) return null;

  return await postJournalEntry({
    entryNumber: `JE-PAY-${Date.now().toString().slice(-6)}`,
    date: new Date(),
    reference: reference || `PAY-${paymentId}`,
    sourceType: 'PAYMENT',
    sourceId: paymentId,
    notes: `Customer payment received: ${reference || paymentId}`,
    createdById,
    lines: [
      {
        accountCode: bankAccountGlCode,
        organizationId: null, // Corporate bank/cash asset, not client merchant
        debit: decAmount,
        credit: 0,
        currency,
        memo: `Receipt into ${bankAccountGlCode} for ${reference || paymentId}`
      },
      {
        accountCode: '1100', // Accounts Receivable
        organizationId,
        debit: 0,
        credit: decAmount,
        currency,
        memo: `AR reduction for payment ${reference || paymentId}`
      }
    ]
  }, txClient);
};

/**
 * Operational Auto-Posting: Driver COD Collection on Delivery (ePOD)
 * CASH: Dr 1020 Cash in Transit - Drivers COD / Cr 2100 Merchant COD Escrow Payable
 * KNET/WAMD/LINK (POS/Online): Dr 1010 Operating/POS-Online Clearing / Cr 2100 Merchant COD Escrow Payable
 */
const postDriverCodCollectionEntry = async ({
  shipmentId,
  trackingNumber,
  organizationId,
  codAmount,
  currency = BASE_CURRENCY,
  driverId,
  createdById,
  paymentMethod = 'CASH'
}, txClient = prisma) => {
  const decAmount = roundDec(codAmount);
  if (decAmount.lte(0)) return null;

  const normalizedMethod = String(paymentMethod || 'CASH').trim().toUpperCase();
  const isCash = normalizedMethod === 'CASH';
  const debitAccountCode = isCash ? '1020' : '1010';
  const debitMemo = isCash
    ? `Driver cash collection for ${trackingNumber || shipmentId}`
    : `POS/Online (${normalizedMethod}) COD clearing for ${trackingNumber || shipmentId}`;

  return await postJournalEntry({
    entryNumber: `JE-COD-COL-${Date.now().toString().slice(-6)}`,
    date: new Date(),
    reference: `EPOD-COD-${trackingNumber || shipmentId}`,
    sourceType: 'COD_COLLECTION',
    sourceId: shipmentId || (trackingNumber ? `ship-${trackingNumber}` : `COD-${Date.now()}`),
    notes: `Driver COD (${normalizedMethod}) collection on delivery for AWB ${trackingNumber || shipmentId || 'N/A'}${driverId ? ` by driver ${driverId}` : ''}`,
    createdById,
    approvedById: createdById,
    lines: [
      {
        accountCode: debitAccountCode,
        driverId: isCash ? (driverId || null) : null,
        debit: decAmount,
        credit: 0,
        currency,
        memo: debitMemo
      },
      {
        accountCode: '2100', // Merchant COD Escrow Payable
        organizationId: organizationId || null,
        debit: 0,
        credit: decAmount,
        currency,
        memo: `Merchant COD escrow liability for ${trackingNumber || shipmentId}`
      }
    ]
  }, txClient);
};

/**
 * Operational Auto-Posting: Driver COD Remittance Handover to Hub Vault
 * Dr 1030 Hub Vault Safe
 * Cr 1020 Cash in Transit - Drivers COD
 */
const postDriverCodRemittanceEntry = async ({
  driverId,
  driverName,
  amount,
  currency = BASE_CURRENCY,
  bagReference,
  shipmentIds = [],
  verifiedById
}, txClient = prisma) => {
  const decAmount = roundDec(amount);
  if (decAmount.lte(0)) return null;

  return await postJournalEntry({
    entryNumber: `JE-COD-${Date.now().toString().slice(-6)}`,
    date: new Date(),
    reference: bagReference || `DRIVER-${driverId}`,
    sourceType: 'COD_REMITTANCE',
    sourceId: bagReference ? `${driverId}:${bagReference}` : `${driverId}:${Date.now()}`,
    notes: `Driver COD handover to Hub Vault from ${driverName} (Bag: ${bagReference || 'N/A'})`,
    createdById: verifiedById,
    approvedById: verifiedById,
    lines: [
      {
        accountCode: '1030', // Hub Vault Safe
        debit: decAmount,
        credit: 0,
        currency,
        memo: `Vault safe deposit from driver ${driverName} (${shipmentIds.length} shipments)`
      },
      {
        accountCode: '1020', // Cash in Transit Driver COD
        debit: 0,
        credit: decAmount,
        currency,
        memo: `Clear driver cash-in-transit for ${driverName}`
      }
    ]
  }, txClient);
};

/**
 * Operational Auto-Posting: Merchant COD Settlement Payout
 * Dr 2100 Merchant Escrow Payable (Gross COD)
 * Cr 1100 Accounts Receivable (Freight Deductions)
 * Cr 4040 COD Handling Fee Revenue (Platform commission)
 * Cr 1010 Bank (Net wire to merchant)
 */
const postMerchantSettlementEntry = async ({
  organizationId,
  grossCodAmount,
  freightDeductions = 0,
  handlingFee = 0,
  netPayout,
  currency = BASE_CURRENCY,
  bankAccountGlCode = '1010',
  reference,
  createdById
}, txClient = prisma) => {
  const gross = roundDec(grossCodAmount);
  const freight = roundDec(freightDeductions);
  const fee = roundDec(handlingFee);
  const payout = roundDec(netPayout);

  const lines = [
    {
      accountCode: '2100', // Merchant Escrow Payable
      organizationId,
      debit: gross,
      credit: 0,
      currency,
      memo: `Release merchant escrow: ${reference}`
    }
  ];

  if (freight.gt(0)) {
    lines.push({
      accountCode: '1100', // Accounts Receivable
      organizationId,
      debit: 0,
      credit: freight,
      currency,
      memo: `Freight deduction from COD settlement: ${reference}`
    });
  }

  if (fee.gt(0)) {
    lines.push({
      accountCode: '4040', // COD Handling Fee Revenue
      organizationId,
      debit: 0,
      credit: fee,
      currency,
      memo: `COD handling fee charged: ${reference}`
    });
  }

  if (payout.gt(0)) {
    lines.push({
      accountCode: bankAccountGlCode,
      organizationId: null, // Corporate bank account
      debit: 0,
      credit: payout,
      currency,
      memo: `Net wire payout to merchant: ${reference}`
    });
  }

  return await postJournalEntry({
    entryNumber: `JE-SETTL-${Date.now().toString().slice(-6)}`,
    date: new Date(),
    reference: reference || `SETTL-${Date.now()}`,
    sourceType: 'COD_MERCHANT_SETTLEMENT',
    sourceId: reference ? `${organizationId}:${reference}` : `${organizationId}:${Date.now()}`,
    notes: `Merchant COD settlement payout: Gross ${gross.toFixed(3)}, Freight ${freight.toFixed(3)}, Fee ${fee.toFixed(3)}, Net ${payout.toFixed(3)} ${currency}`,
    createdById,
    lines
  }, txClient);
};

/**
 * Operational Auto-Posting: Driver Vault Handover Batch Verification
 * Clears 1020 Cash in Transit - Driver COD [driverId] into 1030 Hub Vault Safe,
 * with optional 1160 Driver Shortage Receivable [driverId] or 6050 Cash Variance Expense.
 */
const postDriverVaultHandoverEntry = async ({
  driverId,
  driverName,
  batchId,
  batchNumber,
  expectedCashAmount,
  verifiedCashAmount,
  resolutionType = 'EXACT',
  bagReference,
  shipmentIds = [],
  verifiedById,
  currency = BASE_CURRENCY
}, txClient = prisma) => {
  const verified = roundDec(verifiedCashAmount || 0);
  const expected = expectedCashAmount !== undefined && expectedCashAmount !== null
    ? roundDec(expectedCashAmount)
    : verified;

  if (verified.lt(0) || expected.lt(0)) {
    const error = new Error('Handover amounts cannot be negative.');
    error.statusCode = 400;
    throw error;
  }

  const normalizedResolution = String(resolutionType || 'EXACT').trim().toUpperCase();
  const label = driverName || driverId;
  const ref = batchNumber || bagReference || `BAG-${driverId}`;
  const sourceId = batchId
    ? `handover:${batchId}`
    : (batchNumber ? `handover:${batchNumber}` : `${driverId}:${Date.now()}`);

  const lines = [];

  if (normalizedResolution === 'PARTIAL_FLOAT_RETAINED' || (verified.eq(expected) && normalizedResolution === 'EXACT')) {
    if (verified.lte(0)) return null;
    lines.push(
      {
        accountCode: '1030',
        debit: verified,
        credit: 0,
        currency,
        memo: `Vault safe deposit from driver ${label} (${ref})`
      },
      {
        accountCode: '1020',
        driverId: driverId || null,
        debit: 0,
        credit: verified,
        currency,
        memo: `Clear driver cash-in-transit for ${label} (${ref})`
      }
    );
  } else if (verified.lt(expected)) {
    const shortage = expected.minus(verified);
    const shortageAccount = normalizedResolution === 'EXPENSE_WRITEOFF_6050' ? '6050' : '1160';
    if (verified.gt(0)) {
      lines.push({
        accountCode: '1030',
        debit: verified,
        credit: 0,
        currency,
        memo: `Vault safe deposit (partial count) from driver ${label} (${ref})`
      });
    }
    lines.push({
      accountCode: shortageAccount,
      driverId: shortageAccount === '1160' ? (driverId || null) : null,
      debit: shortage,
      credit: 0,
      currency,
      memo: shortageAccount === '1160'
        ? `Driver shortage receivable (${shortage.toFixed(3)} ${currency}) on ${ref}`
        : `Approved cash shortage write-off (${shortage.toFixed(3)} ${currency}) on ${ref}`
    });
    lines.push({
      accountCode: '1020',
      driverId: driverId || null,
      debit: 0,
      credit: expected,
      currency,
      memo: `Clear full expected driver cash-in-transit for ${label} (${ref})`
    });
  } else {
    // Overage (verified > expected)
    const overage = verified.minus(expected);
    lines.push({
      accountCode: '1030',
      debit: verified,
      credit: 0,
      currency,
      memo: `Vault safe deposit (with overage) from driver ${label} (${ref})`
    });
    if (expected.gt(0)) {
      lines.push({
        accountCode: '1020',
        driverId: driverId || null,
        debit: 0,
        credit: expected,
        currency,
        memo: `Clear expected driver cash-in-transit for ${label} (${ref})`
      });
    }
    if (overage.gt(0)) {
      lines.push({
        accountCode: '6050',
        debit: 0,
        credit: overage,
        currency,
        memo: `Cash overage variance (${overage.toFixed(3)} ${currency}) on ${ref}`
      });
    }
  }

  return await postJournalEntry({
    entryNumber: `JE-VLT-${Date.now().toString().slice(-6)}`,
    date: new Date(),
    reference: ref,
    sourceType: 'COD_VAULT_HANDOVER',
    sourceId,
    notes: `Driver vault handover verified (${normalizedResolution}) for ${label} (${shipmentIds.length} shipments)`,
    createdById: verifiedById,
    approvedById: verifiedById,
    lines
  }, txClient);
};

/**
 * Operational Auto-Posting: First-Mile Pickup Cash Custody
 * Dr 1020 Cash in Transit - Driver COD [driverId]
 * Cr 1100 Accounts Receivable
 */
const postPickupCashCustodyEntry = async ({
  shipmentId,
  trackingNumber,
  organizationId,
  amount,
  currency = BASE_CURRENCY,
  driverId,
  createdById
}, txClient = prisma) => {
  const decAmount = roundDec(amount);
  if (decAmount.lte(0)) return null;

  return await postJournalEntry({
    entryNumber: `JE-PKP-${Date.now().toString().slice(-6)}`,
    date: new Date(),
    reference: `PICKUP-CASH-${trackingNumber || shipmentId}`,
    sourceType: 'PICKUP_CASH_CUSTODY',
    sourceId: shipmentId ? `pickup:${shipmentId}` : (trackingNumber ? `pickup:${trackingNumber}` : `PICKUP-${Date.now()}`),
    notes: `First-mile pickup cash collected for AWB ${trackingNumber || shipmentId || 'N/A'}${driverId ? ` by driver ${driverId}` : ''}`,
    createdById,
    approvedById: createdById,
    lines: [
      {
        accountCode: '1020',
        driverId: driverId || null,
        shipmentId: shipmentId || null,
        debit: decAmount,
        credit: 0,
        currency,
        memo: `Driver pickup cash custody for ${trackingNumber || shipmentId}`
      },
      {
        accountCode: '1100',
        organizationId: organizationId || null,
        shipmentId: shipmentId || null,
        debit: 0,
        credit: decAmount,
        currency,
        memo: `AR reduction from walk-in pickup cash for ${trackingNumber || shipmentId}`
      }
    ]
  }, txClient);
};

/**
 * Operational Auto-Posting: Driver Shortage Repayment
 * Dr 1030 Hub Vault Safe (CASH) or 1010 Operating Bank (BANK/TRANSFER/PAYROLL)
 * Cr 1160 Driver Cash Shortages & Advances [driverId]
 */
const postDriverShortageRepaymentEntry = async ({
  driverId,
  driverName,
  amount,
  method = 'CASH',
  reference,
  notes,
  receivedById,
  currency = BASE_CURRENCY
}, txClient = prisma) => {
  const decAmount = roundDec(amount);
  if (decAmount.lte(0)) return null;

  const normMethod = String(method || 'CASH').trim().toUpperCase();
  const debitAccountCode = ['BANK', 'TRANSFER', 'KNET', 'WAMD', 'PAYROLL'].includes(normMethod) ? '1010' : '1030';
  const label = driverName || driverId;
  const ref = reference || `SHORT-REPAY-${driverId}-${Date.now()}`;

  return await postJournalEntry({
    entryNumber: `JE-SHRT-${Date.now().toString().slice(-6)}`,
    date: new Date(),
    reference: ref,
    sourceType: 'DRIVER_SHORTAGE_REPAYMENT',
    sourceId: reference ? `${driverId}:${reference}` : `${driverId}:${Date.now()}`,
    notes: notes || `Driver shortage repayment (${normMethod}) from ${label}`,
    createdById: receivedById,
    approvedById: receivedById,
    lines: [
      {
        accountCode: debitAccountCode,
        debit: decAmount,
        credit: 0,
        currency,
        memo: `Shortage repayment received via ${normMethod} from ${label}`
      },
      {
        accountCode: '1160',
        driverId: driverId || null,
        debit: 0,
        credit: decAmount,
        currency,
        memo: `Clear driver shortage receivable for ${label}`
      }
    ]
  }, txClient);
};

/**
 * 4-Way Control Account Reconciliation:
 * 1. AR (1100) vs SUM(Organization.balance) - SUM(Organization.unappliedBalance)
 * 2. Driver Custody (1020) vs SUM(DriverVaultEntry net balances)
 * 3. Merchant COD Payable (2100) vs SUM(Delivered Unsettled COD Liability)
 * 4. Accrued Carrier AP (2015) vs SUM(Unbilled Shipment Estimated Costs)
 */
const getControlAccountReconciliation = async ({ asOfDate = new Date() } = {}) => {
  const dateFilter = new Date(asOfDate);
  const controlCodes = ['1100', '1020', '2100', '2015'];

  const accounts = await prisma.account.findMany({
    where: { code: { in: controlCodes } },
    include: {
      journalLines: {
        where: {
          journalEntry: {
            date: { lte: dateFilter },
            status: 'POSTED'
          }
        },
        select: {
          baseDebit: true,
          baseCredit: true
        }
      }
    }
  });

  const glByCode = {};
  for (const acc of accounts) {
    let debits = new Decimal(0);
    let credits = new Decimal(0);
    for (const line of acc.journalLines || []) {
      debits = debits.plus(roundDec(line.baseDebit));
      credits = credits.plus(roundDec(line.baseCredit));
    }
    const net = ['ASSET', 'COGS', 'EXPENSE'].includes(acc.type)
      ? debits.minus(credits)
      : credits.minus(debits);
    glByCode[acc.code] = {
      name: acc.name,
      balance: net
    };
  }

  // 1. AR (1100): Organization.balance - Organization.unappliedBalance
  let arSubLedger = new Decimal(0);
  if (typeof prisma.organization?.findMany === 'function') {
    const orgs = await prisma.organization.findMany({
      where: { active: true },
      select: { balance: true, unappliedBalance: true }
    });
    for (const org of orgs) {
      arSubLedger = arSubLedger.plus(roundDec(org.balance)).minus(roundDec(org.unappliedBalance));
    }
  }

  // 2. Driver Vaults (1020): SUM(DEBIT) - SUM(CREDIT) across DriverVaultEntry
  let driverVaultSubLedger = new Decimal(0);
  if (typeof prisma.driverVaultEntry?.findMany === 'function') {
    const vaultEntries = await prisma.driverVaultEntry.findMany({
      select: { entryType: true, amount: true }
    });
    for (const entry of vaultEntries) {
      const amt = roundDec(entry.amount);
      if (String(entry.entryType).toUpperCase() === 'DEBIT') {
        driverVaultSubLedger = driverVaultSubLedger.plus(amt);
      } else {
        driverVaultSubLedger = driverVaultSubLedger.minus(amt);
      }
    }
  }

  // 3. Merchant COD Payable (2100): Delivered unsettled COD shipments
  let merchantCodSubLedger = new Decimal(0);
  if (typeof prisma.shipment?.findMany === 'function') {
    const codShipments = await prisma.shipment.findMany({
      where: {
        codAmount: { gt: 0 },
        status: 'delivered',
        codStatus: { in: ['COLLECTED', 'PENDING_REMITTANCE', 'REMITTED'] }
      },
      select: { codAmount: true }
    });
    for (const s of codShipments) {
      merchantCodSubLedger = merchantCodSubLedger.plus(roundDec(s.codAmount));
    }
  }

  // 4. Accrued Carrier AP (2015): Unbilled shipment estimated costs
  let accruedApSubLedger = new Decimal(0);
  if (typeof prisma.shipment?.findMany === 'function') {
    const accruedShipments = await prisma.shipment.findMany({
      where: {
        costStatus: { in: ['ESTIMATED_TARIFF', 'QUOTED', 'ACCRUED_ERP'] }
      },
      select: { rateCardCost: true, carrierQuotedCost: true, costPrice: true }
    });
    for (const s of accruedShipments) {
      const estCost = s.rateCardCost ?? s.carrierQuotedCost ?? s.costPrice ?? 0;
      accruedApSubLedger = accruedApSubLedger.plus(roundDec(estCost));
    }
  }

  const buildCheck = (code, defaultName, subLedgerDec) => {
    const glDec = glByCode[code]?.balance || new Decimal(0);
    const varianceDec = glDec.minus(subLedgerDec);
    return {
      code,
      name: glByCode[code]?.name || defaultName,
      glBalance: toApiAmount(glDec),
      subLedgerBalance: toApiAmount(subLedgerDec),
      variance: toApiAmount(varianceDec),
      isBalanced: varianceDec.abs().lte(0.005)
    };
  };

  const checks = [
    buildCheck('1100', 'Accounts Receivable (Trade Debtors)', arSubLedger),
    buildCheck('1020', 'Cash in Transit - Driver COD', driverVaultSubLedger),
    buildCheck('2100', 'Merchant COD Escrow Payable', merchantCodSubLedger),
    buildCheck('2015', 'Accrued Carrier AP (Unbilled)', accruedApSubLedger)
  ];

  return {
    asOfDate: dateFilter.toISOString(),
    currency: BASE_CURRENCY,
    allBalanced: checks.every(c => c.isBalanced),
    checks
  };
};

module.exports = {
  postJournalEntry,
  reverseJournalEntry,
  getTrialBalance,
  getBalanceSheet,
  getIncomeStatement,
  getAccountLedger,
  listJournalEntries,
  listAccounts,
  createAccount,
  listAccountingPeriods,
  closeAccountingPeriod,
  reopenAccountingPeriod,
  postShipmentBookingEntry,
  postPaymentReceiptEntry,
  postDriverCodCollectionEntry,
  postDriverCodRemittanceEntry,
  postDriverVaultHandoverEntry,
  postPickupCashCustodyEntry,
  postDriverShortageRepaymentEntry,
  postMerchantSettlementEntry,
  getControlAccountReconciliation,
  getOrCreateOpenPeriod,
  resolveRevenueAccountCode,
  resolveCarrierCogsAccountCode,
  BASE_CURRENCY
};
