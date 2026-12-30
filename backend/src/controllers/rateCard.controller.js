const { prisma } = require('../config/database');
const logger = require('../utils/logger');
const { handleControllerError } = require('../utils/controllerError');
const RateCardService = require('../services/RateCardService');
const {
    legacyCardToSection,
    validateSections,
    diffRateCardSections,
} = require('../services/rateCardSchema');

const writeAuditLog = async (req, action, resourceId, oldValues = null, newValues = null) => {
    try {
        await prisma.systemAuditLog.create({
            data: {
                userId: req.user?.id || null,
                action,
                resource: 'RateCard',
                resourceId: resourceId ? String(resourceId) : null,
                oldValues: oldValues || undefined,
                newValues: newValues || undefined,
                ipAddress: req.ip || null,
                userAgent: req.get?.('user-agent') || null,
            },
        });
    } catch (err) {
        logger.warn(`Failed writing RateCard audit log (${action}): ${err.message}`);
    }
};

const findCardByIdOrCode = async (idOrCode) => {
    const clean = String(idOrCode || '').trim();
    if (!clean) return null;
    return prisma.rateCard.findFirst({
        where: {
            OR: [{ id: clean }, { code: clean.toUpperCase() }],
        },
        include: {
            assignments: {
                include: {
                    organization: { select: { id: true, name: true } },
                    user: { select: { id: true, name: true, email: true, organizationId: true } },
                },
            },
        },
    });
};

const summarizeCard = (card) => {
    const sections = Array.isArray(card.sections) ? card.sections : [];
    const assignments = Array.isArray(card.assignments) ? card.assignments : [];
    const orgCount = assignments.filter((a) => a.organizationId).length;
    const userCount = assignments.filter((a) => a.userId).length;
    return {
        id: card.id,
        code: card.code,
        name: card.name,
        currency: card.currency,
        pricingMode: card.pricingMode,
        status: card.status,
        isSystem: card.isSystem,
        version: card.version,
        notes: card.notes,
        sectionCount: sections.length,
        carriers: sections.map((s) => ({
            id: s.id,
            carrierCode: s.carrierCode,
            title: s.title,
            subtitle: s.subtitle,
        })),
        orgCount,
        userCount,
        publishedAt: card.publishedAt,
        updatedAt: card.updatedAt,
        createdAt: card.createdAt,
    };
};

exports.listRateCards = async (req, res) => {
    try {
        const cards = await prisma.rateCard.findMany({
            include: {
                assignments: {
                    select: { id: true, organizationId: true, userId: true },
                },
            },
            orderBy: [{ isSystem: 'asc' }, { updatedAt: 'desc' }],
        });
        return res.status(200).json({
            success: true,
            data: cards.map(summarizeCard),
        });
    } catch (err) {
        return handleControllerError(res, err, 'List rate cards');
    }
};

exports.getRateCard = async (req, res) => {
    try {
        const card = await findCardByIdOrCode(req.params.id);
        if (!card) {
            return res.status(404).json({ success: false, error: 'Rate card not found' });
        }
        const revisions = await prisma.rateCardRevision.findMany({
            where: { rateCardId: card.id },
            select: { id: true, version: true, summary: true, pushedById: true, createdAt: true },
            orderBy: { version: 'desc' },
            take: 25,
        });
        return res.status(200).json({
            success: true,
            data: {
                ...card,
                revisions,
            },
        });
    } catch (err) {
        return handleControllerError(res, err, 'Get rate card');
    }
};

exports.createRateCard = async (req, res) => {
    try {
        const { name, code, currency = 'KWD', pricingMode = 'SELLING_PRICE', notes = '', fromId, sections } = req.body || {};

        let initialSections = [];
        let baseName = String(name || '').trim();
        let baseCurrency = String(currency || 'KWD').trim().toUpperCase().slice(0, 3);
        let baseMode = RateCardService.normalizePricingMode(pricingMode);
        let baseNotes = String(notes || '');

        if (fromId) {
            const source = await findCardByIdOrCode(fromId);
            if (!source) {
                return res.status(404).json({ success: false, error: 'Source rate card not found' });
            }
            initialSections = validateSections(source.sections || []);
            if (!baseName) baseName = `${source.name} (Copy)`;
            baseCurrency = source.currency || baseCurrency;
            baseMode = source.pricingMode || baseMode;
            baseNotes = notes !== undefined ? String(notes) : (source.notes || '');
        } else if (Array.isArray(sections)) {
            initialSections = validateSections(sections);
        }

        if (!baseName) {
            return res.status(400).json({ success: false, error: 'Rate card name is required' });
        }

        let cleanCode = String(code || baseName)
            .trim()
            .toUpperCase()
            .replace(/[^A-Z0-9_-]+/g, '_')
            .replace(/^_+|_+$/g, '')
            .slice(0, 64);
        if (!cleanCode) cleanCode = `CARD_${Date.now()}`;

        const existingCode = await prisma.rateCard.findUnique({ where: { code: cleanCode } });
        if (existingCode) {
            cleanCode = `${cleanCode}_${Date.now().toString().slice(-4)}`;
        }

        const created = await prisma.rateCard.create({
            data: {
                code: cleanCode,
                name: baseName,
                currency: baseCurrency,
                pricingMode: baseMode,
                status: 'DRAFT',
                isSystem: false,
                version: 1,
                notes: baseNotes || null,
                sections: initialSections,
                createdById: req.user?.id || null,
                updatedById: req.user?.id || null,
            },
        });

        await writeAuditLog(req, 'CREATE_RATE_CARD', created.id, null, {
            code: created.code,
            name: created.name,
            fromId: fromId || null,
        });
        await RateCardService.syncFromDb();

        return res.status(201).json({ success: true, data: created });
    } catch (err) {
        return handleControllerError(res, err, 'Create rate card');
    }
};

exports.updateRateCard = async (req, res) => {
    try {
        const card = await findCardByIdOrCode(req.params.id);
        if (!card) {
            return res.status(404).json({ success: false, error: 'Rate card not found' });
        }

        const { name, code, currency, pricingMode, notes, sections, version, confirmPush } = req.body || {};

        if (version !== undefined && Number(version) !== card.version) {
            return res.status(409).json({
                success: false,
                code: 'VERSION_CONFLICT',
                error: 'Rate card was updated by another user. Reload before saving.',
                currentVersion: card.version,
            });
        }

        const nextSections = sections !== undefined
            ? validateSections(sections, { requireNonEmpty: card.status === 'PUBLISHED' })
            : (card.sections || []);

        const nextName = name !== undefined ? String(name).trim() : card.name;
        if (!nextName) {
            return res.status(400).json({ success: false, error: 'Rate card name is required' });
        }

        const nextCode = code !== undefined
            ? String(code).trim().toUpperCase().replace(/[^A-Z0-9_-]+/g, '_')
            : card.code;
        if (nextCode !== card.code) {
            const clash = await prisma.rateCard.findUnique({ where: { code: nextCode } });
            if (clash && clash.id !== card.id) {
                return res.status(409).json({ success: false, error: `Rate card code '${nextCode}' already exists.` });
            }
        }

        const nextCurrency = currency !== undefined ? String(currency).trim().toUpperCase().slice(0, 3) : card.currency;
        const nextMode = pricingMode !== undefined ? RateCardService.normalizePricingMode(pricingMode) : card.pricingMode;
        const nextNotes = notes !== undefined ? (notes ? String(notes) : null) : card.notes;

        const diff = diffRateCardSections(card.sections || [], nextSections);

        if (card.status === 'PUBLISHED' && !confirmPush) {
            const orgCount = (card.assignments || []).filter((a) => a.organizationId).length;
            const userCount = (card.assignments || []).filter((a) => a.userId).length;
            return res.status(409).json({
                success: false,
                code: 'CONFIRM_PUSH_REQUIRED',
                error: 'Confirmation required to push changes to a published rate card.',
                diff,
                assigneeCounts: { organizations: orgCount, users: userCount },
            });
        }

        const nextVersion = card.version + 1;
        const updated = await prisma.$transaction(async (tx) => {
            const saved = await tx.rateCard.update({
                where: { id: card.id },
                data: {
                    code: nextCode,
                    name: nextName,
                    currency: nextCurrency,
                    pricingMode: nextMode,
                    notes: nextNotes,
                    sections: nextSections,
                    version: nextVersion,
                    updatedById: req.user?.id || null,
                },
            });

            if (card.status === 'PUBLISHED') {
                await tx.rateCardRevision.create({
                    data: {
                        rateCardId: card.id,
                        version: nextVersion,
                        name: nextName,
                        currency: nextCurrency,
                        pricingMode: nextMode,
                        notes: nextNotes,
                        sections: nextSections,
                        summary: `Pushed ${diff.count} cell change(s)`,
                        pushedById: req.user?.id || null,
                    },
                });
            }

            return saved;
        });

        await writeAuditLog(req, card.status === 'PUBLISHED' ? 'PUSH_RATE_CARD' : 'UPDATE_RATE_CARD', card.id, {
            version: card.version,
            changedCells: diff.count,
        }, {
            version: nextVersion,
            changes: diff.changes.slice(0, 50),
        });
        await RateCardService.syncFromDb();

        return res.status(200).json({ success: true, data: updated, diff });
    } catch (err) {
        return handleControllerError(res, err, 'Update rate card');
    }
};

exports.publishRateCard = async (req, res) => {
    try {
        const card = await findCardByIdOrCode(req.params.id);
        if (!card) {
            return res.status(404).json({ success: false, error: 'Rate card not found' });
        }

        const validatedSections = validateSections(card.sections || [], { requireNonEmpty: true });
        const nextVersion = card.version + 1;

        const updated = await prisma.$transaction(async (tx) => {
            const saved = await tx.rateCard.update({
                where: { id: card.id },
                data: {
                    status: 'PUBLISHED',
                    publishedAt: new Date(),
                    version: nextVersion,
                    sections: validatedSections,
                    updatedById: req.user?.id || null,
                },
            });
            await tx.rateCardRevision.create({
                data: {
                    rateCardId: card.id,
                    version: nextVersion,
                    name: saved.name,
                    currency: saved.currency,
                    pricingMode: saved.pricingMode,
                    notes: saved.notes,
                    sections: validatedSections,
                    summary: 'Published rate card',
                    pushedById: req.user?.id || null,
                },
            });
            return saved;
        });

        await writeAuditLog(req, 'PUBLISH_RATE_CARD', card.id, { status: card.status }, { status: 'PUBLISHED', version: nextVersion });
        await RateCardService.syncFromDb();

        return res.status(200).json({ success: true, data: updated });
    } catch (err) {
        return handleControllerError(res, err, 'Publish rate card');
    }
};

exports.archiveRateCard = async (req, res) => {
    try {
        const card = await findCardByIdOrCode(req.params.id);
        if (!card) {
            return res.status(404).json({ success: false, error: 'Rate card not found' });
        }
        if (card.isSystem) {
            return res.status(400).json({ success: false, error: 'System rate cards cannot be archived.' });
        }

        const updated = await prisma.rateCard.update({
            where: { id: card.id },
            data: {
                status: 'ARCHIVED',
                version: card.version + 1,
                updatedById: req.user?.id || null,
            },
        });

        await writeAuditLog(req, 'ARCHIVE_RATE_CARD', card.id, { status: card.status }, { status: 'ARCHIVED' });
        await RateCardService.syncFromDb();

        return res.status(200).json({ success: true, data: updated });
    } catch (err) {
        return handleControllerError(res, err, 'Archive rate card');
    }
};

exports.deleteRateCard = async (req, res) => {
    try {
        const card = await findCardByIdOrCode(req.params.id);
        if (!card) {
            return res.status(404).json({ success: false, error: 'Rate card not found' });
        }
        if (card.isSystem) {
            return res.status(400).json({ success: false, error: 'Cannot delete system rate card.' });
        }

        const activeCount = (card.assignments || []).length;
        const force = String(req.query.force || '').toLowerCase() === 'true';
        if (activeCount > 0 && !force) {
            return res.status(409).json({
                success: false,
                code: 'CARD_HAS_ASSIGNMENTS',
                error: `Rate card is currently assigned to ${activeCount} target(s). Unassign or confirm force delete.`,
                activeAssignments: activeCount,
            });
        }

        await prisma.rateCard.delete({ where: { id: card.id } });
        await writeAuditLog(req, 'DELETE_RATE_CARD', card.id, { code: card.code, name: card.name, activeCount }, null);
        await RateCardService.syncFromDb();

        return res.status(200).json({ success: true, message: `Rate card '${card.code}' deleted.` });
    } catch (err) {
        return handleControllerError(res, err, 'Delete rate card');
    }
};

exports.setAssignments = async (req, res) => {
    try {
        const card = await findCardByIdOrCode(req.params.id);
        if (!card) {
            return res.status(404).json({ success: false, error: 'Rate card not found' });
        }

        const organizationIds = Array.isArray(req.body?.organizationIds)
            ? Array.from(new Set(req.body.organizationIds.filter(Boolean).map(String)))
            : [];
        const userIds = Array.isArray(req.body?.userIds)
            ? Array.from(new Set(req.body.userIds.filter(Boolean).map(String)))
            : [];
        const confirmReplace = Boolean(req.body?.confirmReplace);

        const existingConflicts = await prisma.rateCardAssignment.findMany({
            where: {
                rateCardId: { not: card.id },
                OR: [
                    ...(organizationIds.length ? [{ organizationId: { in: organizationIds } }] : []),
                    ...(userIds.length ? [{ userId: { in: userIds } }] : []),
                ],
            },
            include: {
                rateCard: { select: { id: true, code: true, name: true } },
                organization: { select: { id: true, name: true } },
                user: { select: { id: true, name: true, email: true } },
            },
        });

        if (existingConflicts.length > 0 && !confirmReplace) {
            return res.status(409).json({
                success: false,
                code: 'ASSIGNMENT_CONFLICT',
                error: 'One or more targets already have a different rate card assigned.',
                conflicts: existingConflicts.map((c) => ({
                    type: c.organizationId ? 'organization' : 'user',
                    targetId: c.organizationId || c.userId,
                    targetName: c.organization?.name || c.user?.name || c.user?.email,
                    existingCardId: c.rateCard.id,
                    existingCardCode: c.rateCard.code,
                    existingCardName: c.rateCard.name,
                })),
            });
        }

        await prisma.$transaction(async (tx) => {
            if (organizationIds.length) {
                await tx.rateCardAssignment.deleteMany({
                    where: { organizationId: { in: organizationIds }, rateCardId: { not: card.id } },
                });
            }
            if (userIds.length) {
                await tx.rateCardAssignment.deleteMany({
                    where: { userId: { in: userIds }, rateCardId: { not: card.id } },
                });
            }

            await tx.rateCardAssignment.deleteMany({ where: { rateCardId: card.id } });

            const toCreate = [
                ...organizationIds.map((organizationId) => ({
                    rateCardId: card.id,
                    organizationId,
                    assignedById: req.user?.id || null,
                })),
                ...userIds.map((userId) => ({
                    rateCardId: card.id,
                    userId,
                    assignedById: req.user?.id || null,
                })),
            ];

            if (toCreate.length > 0) {
                await tx.rateCardAssignment.createMany({ data: toCreate });
            }
        });

        await writeAuditLog(req, 'ASSIGN_RATE_CARD', card.id, null, { organizationIds, userIds });
        await RateCardService.syncFromDb();

        const updated = await findCardByIdOrCode(card.id);
        return res.status(200).json({ success: true, data: updated });
    } catch (err) {
        return handleControllerError(res, err, 'Assign rate card');
    }
};

exports.listRevisions = async (req, res) => {
    try {
        const card = await findCardByIdOrCode(req.params.id);
        if (!card) {
            return res.status(404).json({ success: false, error: 'Rate card not found' });
        }
        const revisions = await prisma.rateCardRevision.findMany({
            where: { rateCardId: card.id },
            orderBy: { version: 'desc' },
        });
        return res.status(200).json({ success: true, data: revisions });
    } catch (err) {
        return handleControllerError(res, err, 'List rate card revisions');
    }
};

exports.restoreRevision = async (req, res) => {
    try {
        const card = await findCardByIdOrCode(req.params.id);
        if (!card) {
            return res.status(404).json({ success: false, error: 'Rate card not found' });
        }
        const rev = await prisma.rateCardRevision.findFirst({
            where: { id: req.params.revisionId, rateCardId: card.id },
        });
        if (!rev) {
            return res.status(404).json({ success: false, error: 'Revision not found' });
        }

        const diff = diffRateCardSections(card.sections || [], rev.sections || []);
        if (card.status === 'PUBLISHED' && !req.body?.confirmPush) {
            const orgCount = (card.assignments || []).filter((a) => a.organizationId).length;
            const userCount = (card.assignments || []).filter((a) => a.userId).length;
            return res.status(409).json({
                success: false,
                code: 'CONFIRM_PUSH_REQUIRED',
                error: 'Confirmation required to restore this revision on a published rate card.',
                diff,
                assigneeCounts: { organizations: orgCount, users: userCount },
            });
        }

        const nextVersion = card.version + 1;
        const updated = await prisma.$transaction(async (tx) => {
            const saved = await tx.rateCard.update({
                where: { id: card.id },
                data: {
                    name: rev.name,
                    currency: rev.currency,
                    pricingMode: rev.pricingMode,
                    notes: rev.notes,
                    sections: rev.sections,
                    version: nextVersion,
                    updatedById: req.user?.id || null,
                },
            });
            await tx.rateCardRevision.create({
                data: {
                    rateCardId: card.id,
                    version: nextVersion,
                    name: rev.name,
                    currency: rev.currency,
                    pricingMode: rev.pricingMode,
                    notes: rev.notes,
                    sections: rev.sections,
                    summary: `Restored from version ${rev.version}`,
                    pushedById: req.user?.id || null,
                },
            });
            return saved;
        });

        await writeAuditLog(req, 'RESTORE_RATE_CARD_REVISION', card.id, { fromVersion: card.version }, { restoredVersion: rev.version, newVersion: nextVersion });
        await RateCardService.syncFromDb();

        return res.status(200).json({ success: true, data: updated });
    } catch (err) {
        return handleControllerError(res, err, 'Restore rate card revision');
    }
};

exports.importRateCard = async (req, res) => {
    try {
        const { id, name, carrierCode = 'DGR', currency = 'KWD', pricingMode = 'SELLING_PRICE', fileBase64 } = req.body || {};
        if (!id || !name || !fileBase64) {
            return res.status(400).json({ success: false, error: 'Rate card id, name, and fileBase64 are required.' });
        }

        const parsed = await RateCardService.importRateCardFromBase64({
            id,
            name,
            carrierCode,
            currency,
            pricingMode,
            fileBase64,
            returnFull: true,
            persistFile: false,
        });

        const sections = validateSections([legacyCardToSection(parsed)], { requireNonEmpty: true });
        const code = String(parsed.id || id).trim().toUpperCase();

        const existing = await prisma.rateCard.findUnique({ where: { code } });
        let saved;
        if (existing) {
            saved = await prisma.rateCard.update({
                where: { id: existing.id },
                data: {
                    name: parsed.name || name,
                    currency: parsed.currency || currency,
                    pricingMode: parsed.pricingMode || pricingMode,
                    sections,
                    version: existing.version + 1,
                    updatedById: req.user?.id || null,
                },
            });
        } else {
            saved = await prisma.rateCard.create({
                data: {
                    code,
                    name: parsed.name || name,
                    currency: parsed.currency || currency,
                    pricingMode: parsed.pricingMode || pricingMode,
                    status: 'DRAFT',
                    isSystem: false,
                    version: 1,
                    sections,
                    createdById: req.user?.id || null,
                    updatedById: req.user?.id || null,
                },
            });
        }

        await writeAuditLog(req, 'IMPORT_RATE_CARD_XLSX', saved.id, null, { code: saved.code, carrierCode });
        await RateCardService.syncFromDb();

        return res.status(201).json({ success: true, data: saved });
    } catch (err) {
        return handleControllerError(res, err, 'Import rate card');
    }
};
