-- Migration: 20261208120000_whatsapp_production_upgrade
-- Description: Additive schema upgrade for WhatsApp policy versions, config revisions, unified notification identity,
--              policy decisions, dispatch attempts, fallback approvals, receipt events, queue leases, audited access, and operational alerts.
-- Target Engine: MySQL 8.0+ (InnoDB)
-- Safety: Strictly additive. Preserves all existing ShipmentNotificationLog rows, IDs, and historical data.

-- 1. Safely drop existing ShipmentNotificationLog_shipmentId_fkey if present so shipmentId can become nullable (ON DELETE SET NULL)
SET @has_shipment_fk = (
    SELECT COUNT(*)
    FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS
    WHERE CONSTRAINT_SCHEMA = DATABASE()
      AND TABLE_NAME = 'ShipmentNotificationLog'
      AND CONSTRAINT_NAME = 'ShipmentNotificationLog_shipmentId_fkey'
      AND CONSTRAINT_TYPE = 'FOREIGN KEY'
);
SET @sql = IF(
    @has_shipment_fk > 0,
    'ALTER TABLE `ShipmentNotificationLog` DROP FOREIGN KEY `ShipmentNotificationLog_shipmentId_fkey`',
    'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. Extend ShipmentNotificationLog (additive columns + nullable shipmentId/trackingNumber)
ALTER TABLE `ShipmentNotificationLog`
    ADD COLUMN `acceptedAt` DATETIME(3) NULL,
    ADD COLUMN `chatwootSourceId` VARCHAR(191) NULL,
    ADD COLUMN `configVersion` INTEGER NULL,
    ADD COLUMN `confirmedInboxId` VARCHAR(64) NULL,
    ADD COLUMN `confirmedSenderId` VARCHAR(191) NULL,
    ADD COLUMN `confirmedSenderPhone` VARCHAR(64) NULL,
    ADD COLUMN `dedupeKey` VARCHAR(191) NULL,
    ADD COLUMN `deliveredAt` DATETIME(3) NULL,
    ADD COLUMN `failedAt` DATETIME(3) NULL,
    ADD COLUMN `initiatedById` VARCHAR(191) NULL,
    ADD COLUMN `initiatedByName` VARCHAR(191) NULL,
    ADD COLUMN `intendedInboxId` VARCHAR(64) NULL,
    ADD COLUMN `intendedSenderId` VARCHAR(191) NULL,
    ADD COLUMN `intendedSenderPhone` VARCHAR(64) NULL,
    ADD COLUMN `isEstimatedPreview` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `leaseExpiresAt` DATETIME(3) NULL,
    ADD COLUMN `leaseOwner` VARCHAR(128) NULL,
    ADD COLUMN `messageCategory` VARCHAR(64) NOT NULL DEFAULT 'SHIPMENT_LIFECYCLE',
    ADD COLUMN `needsOperatorReview` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `notificationKey` VARCHAR(191) NULL,
    ADD COLUMN `operatorReason` TEXT NULL,
    ADD COLUMN `providerMessageId` VARCHAR(191) NULL,
    ADD COLUMN `queuedDueAt` DATETIME(3) NULL,
    ADD COLUMN `readAt` DATETIME(3) NULL,
    ADD COLUMN `receiptState` VARCHAR(32) NOT NULL DEFAULT 'UNKNOWN',
    ADD COLUMN `reviewReason` TEXT NULL,
    ADD COLUMN `ruleVersion` INTEGER NULL,
    ADD COLUMN `senderMismatch` BOOLEAN NOT NULL DEFAULT false,
    MODIFY `shipmentId` VARCHAR(191) NULL,
    MODIFY `trackingNumber` VARCHAR(191) NULL;

-- 3. Extend WhatsAppConfig
ALTER TABLE `WhatsAppConfig`
    ADD COLUMN `authOtpPolicy` JSON NULL,
    ADD COLUMN `autoDeleteEnabled` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `billingPolicy` JSON NULL,
    ADD COLUMN `defaultLanguage` VARCHAR(32) NOT NULL DEFAULT 'en_US',
    ADD COLUMN `expectedSenderId` VARCHAR(191) NULL,
    ADD COLUMN `expectedSenderInboxId` VARCHAR(64) NULL,
    ADD COLUMN `expectedSenderPhone` VARCHAR(64) NULL,
    ADD COLUMN `missingReceiptThresholdMinutes` INTEGER NOT NULL DEFAULT 60,
    ADD COLUMN `overdueQueueThresholdMinutes` INTEGER NOT NULL DEFAULT 15,
    ADD COLUMN `repetitionConfig` JSON NULL,
    ADD COLUMN `retentionDays` INTEGER NOT NULL DEFAULT 365,
    ADD COLUMN `staffActionsPolicy` JSON NULL,
    ADD COLUMN `supportPolicy` JSON NULL,
    ADD COLUMN `updatedById` VARCHAR(191) NULL,
    ADD COLUMN `version` INTEGER NOT NULL DEFAULT 1;

-- 4. Extend WhatsAppEventRule
ALTER TABLE `WhatsAppEventRule`
    ADD COLUMN `category` VARCHAR(64) NOT NULL DEFAULT 'SHIPMENT_LIFECYCLE',
    ADD COLUMN `language` VARCHAR(32) NOT NULL DEFAULT 'en_US',
    ADD COLUMN `repetitionConfig` JSON NULL,
    ADD COLUMN `requiresReason` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `ruleVersion` INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN `senderRoute` VARCHAR(128) NULL,
    ADD COLUMN `variableMappings` JSON NULL;

-- 5. Create WhatsAppConfigRevision
CREATE TABLE `WhatsAppConfigRevision` (
    `id` VARCHAR(191) NOT NULL,
    `configId` VARCHAR(191) NOT NULL,
    `version` INTEGER NOT NULL,
    `changeSummary` TEXT NULL,
    `diffJson` JSON NULL,
    `snapshotJson` JSON NOT NULL,
    `changedById` VARCHAR(191) NULL,
    `changedByName` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `WhatsAppConfigRevision_config_created_idx`(`configId`, `createdAt`),
    UNIQUE INDEX `WhatsAppConfigRevision_config_version_uq`(`configId`, `version`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 6. Create WhatsAppPolicyDecision
CREATE TABLE `WhatsAppPolicyDecision` (
    `id` VARCHAR(191) NOT NULL,
    `notificationLogId` VARCHAR(191) NULL,
    `shipmentId` VARCHAR(191) NULL,
    `trackingNumber` VARCHAR(191) NULL,
    `messageCategory` VARCHAR(64) NOT NULL DEFAULT 'SHIPMENT_LIFECYCLE',
    `eventType` VARCHAR(128) NOT NULL,
    `requestedRole` VARCHAR(64) NULL,
    `normalizedRole` VARCHAR(64) NOT NULL,
    `recipientMasked` VARCHAR(64) NULL,
    `notificationKey` VARCHAR(191) NULL,
    `dedupeKey` VARCHAR(191) NULL,
    `outcome` VARCHAR(64) NOT NULL,
    `reasonCode` VARCHAR(128) NOT NULL,
    `reasonMessage` TEXT NULL,
    `isForced` BOOLEAN NOT NULL DEFAULT false,
    `operatorReason` TEXT NULL,
    `configVersion` INTEGER NULL,
    `ruleVersion` INTEGER NULL,
    `templateName` VARCHAR(191) NULL,
    `templateLanguage` VARCHAR(32) NULL,
    `intendedProvider` VARCHAR(64) NULL,
    `intendedSenderId` VARCHAR(191) NULL,
    `intendedInboxId` VARCHAR(64) NULL,
    `evaluatedById` VARCHAR(191) NULL,
    `evaluatedByName` VARCHAR(191) NULL,
    `metadataJson` JSON NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `WAPolicyDecision_log_created_idx`(`notificationLogId`, `createdAt`),
    INDEX `WAPolicyDecision_ship_event_created_idx`(`shipmentId`, `eventType`, `createdAt`),
    INDEX `WAPolicyDecision_outcome_created_idx`(`outcome`, `createdAt`),
    INDEX `WAPolicyDecision_notif_key_idx`(`notificationKey`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 7. Create WhatsAppDispatchAttempt
CREATE TABLE `WhatsAppDispatchAttempt` (
    `id` VARCHAR(191) NOT NULL,
    `notificationLogId` VARCHAR(191) NOT NULL,
    `attemptNumber` INTEGER NOT NULL DEFAULT 1,
    `provider` VARCHAR(64) NOT NULL,
    `templateName` VARCHAR(191) NULL,
    `templateLanguage` VARCHAR(32) NULL,
    `recipientMasked` VARCHAR(64) NULL,
    `intendedSenderId` VARCHAR(191) NULL,
    `intendedSenderPhone` VARCHAR(64) NULL,
    `intendedInboxId` VARCHAR(64) NULL,
    `confirmedSenderId` VARCHAR(191) NULL,
    `confirmedSenderPhone` VARCHAR(64) NULL,
    `confirmedInboxId` VARCHAR(64) NULL,
    `senderMismatch` BOOLEAN NOT NULL DEFAULT false,
    `providerMessageId` VARCHAR(191) NULL,
    `chatwootMessageId` VARCHAR(191) NULL,
    `chatwootConversationId` VARCHAR(191) NULL,
    `status` VARCHAR(64) NOT NULL,
    `httpStatus` INTEGER NULL,
    `errorCode` VARCHAR(128) NULL,
    `errorMessage` TEXT NULL,
    `fallbackApprovalId` VARCHAR(191) NULL,
    `reconciliationEvidence` JSON NULL,
    `requestRedactedJson` JSON NULL,
    `responseRedactedJson` JSON NULL,
    `startedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `completedAt` DATETIME(3) NULL,
    `reconciledAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `WADispatchAttempt_log_created_idx`(`notificationLogId`, `createdAt`),
    INDEX `WADispatchAttempt_provider_msg_idx`(`providerMessageId`),
    INDEX `WADispatchAttempt_chatwoot_msg_idx`(`chatwootMessageId`),
    INDEX `WADispatchAttempt_status_created_idx`(`status`, `createdAt`),
    UNIQUE INDEX `WADispatchAttempt_log_attempt_uq`(`notificationLogId`, `attemptNumber`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 8. Create WhatsAppFallbackApproval
CREATE TABLE `WhatsAppFallbackApproval` (
    `id` VARCHAR(191) NOT NULL,
    `notificationLogId` VARCHAR(191) NOT NULL,
    `status` VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    `previousAttemptId` VARCHAR(191) NULL,
    `previousAttemptEvidence` JSON NULL,
    `requestedProvider` VARCHAR(64) NOT NULL,
    `requestedSenderId` VARCHAR(191) NULL,
    `requestedSenderPhone` VARCHAR(64) NULL,
    `requestedInboxId` VARCHAR(64) NULL,
    `chosenProvider` VARCHAR(64) NULL,
    `chosenSenderId` VARCHAR(191) NULL,
    `chosenSenderPhone` VARCHAR(64) NULL,
    `chosenInboxId` VARCHAR(64) NULL,
    `requestReason` TEXT NULL,
    `decisionReason` TEXT NULL,
    `requestedById` VARCHAR(191) NULL,
    `requestedByName` VARCHAR(191) NULL,
    `approvedById` VARCHAR(191) NULL,
    `approvedByName` VARCHAR(191) NULL,
    `decidedAt` DATETIME(3) NULL,
    `executedAt` DATETIME(3) NULL,
    `expiresAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `WAFallbackApproval_status_created_idx`(`status`, `createdAt`),
    INDEX `WAFallbackApproval_log_created_idx`(`notificationLogId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 9. Create WhatsAppReceiptEvent
CREATE TABLE `WhatsAppReceiptEvent` (
    `id` VARCHAR(191) NOT NULL,
    `notificationLogId` VARCHAR(191) NULL,
    `provider` VARCHAR(64) NOT NULL,
    `providerMessageId` VARCHAR(191) NULL,
    `chatwootMessageId` VARCHAR(191) NULL,
    `confirmedSenderId` VARCHAR(191) NULL,
    `confirmedInboxId` VARCHAR(64) NULL,
    `rawStatus` VARCHAR(64) NOT NULL,
    `normalizedState` VARCHAR(32) NOT NULL,
    `eventTimestamp` DATETIME(3) NULL,
    `idempotencyHash` VARCHAR(128) NOT NULL,
    `applied` BOOLEAN NOT NULL DEFAULT false,
    `ignoredReason` VARCHAR(191) NULL,
    `errorCode` VARCHAR(128) NULL,
    `errorMessage` TEXT NULL,
    `sourceWebhook` VARCHAR(64) NOT NULL,
    `payloadRedacted` JSON NULL,
    `receivedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `WhatsAppReceiptEvent_idempotencyHash_key`(`idempotencyHash`),
    INDEX `WAReceiptEvent_log_created_idx`(`notificationLogId`, `createdAt`),
    INDEX `WAReceiptEvent_provider_msg_idx`(`providerMessageId`),
    INDEX `WAReceiptEvent_chatwoot_msg_idx`(`chatwootMessageId`),
    INDEX `WAReceiptEvent_prov_state_recv_idx`(`provider`, `normalizedState`, `receivedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 10. Create WhatsAppQueueLease
CREATE TABLE `WhatsAppQueueLease` (
    `lockKey` VARCHAR(128) NOT NULL,
    `ownerId` VARCHAR(128) NOT NULL,
    `lockedUntil` DATETIME(3) NOT NULL,
    `metadata` JSON NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `WAQueueLease_locked_until_idx`(`lockedUntil`),
    PRIMARY KEY (`lockKey`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 11. Create WhatsAppAuditAccessLog
CREATE TABLE `WhatsAppAuditAccessLog` (
    `id` VARCHAR(191) NOT NULL,
    `action` VARCHAR(64) NOT NULL,
    `notificationLogId` VARCHAR(191) NULL,
    `actorId` VARCHAR(191) NOT NULL,
    `actorName` VARCHAR(191) NULL,
    `actorRole` VARCHAR(64) NULL,
    `reason` TEXT NULL,
    `filterSnapshot` JSON NULL,
    `rowCount` INTEGER NULL,
    `ipAddress` VARCHAR(128) NULL,
    `userAgent` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `WAAuditAccess_log_created_idx`(`notificationLogId`, `createdAt`),
    INDEX `WAAuditAccess_actor_created_idx`(`actorId`, `createdAt`),
    INDEX `WAAuditAccess_action_created_idx`(`action`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 12. Create WhatsAppOperationalAlert
CREATE TABLE `WhatsAppOperationalAlert` (
    `id` VARCHAR(191) NOT NULL,
    `alertType` VARCHAR(64) NOT NULL,
    `severity` VARCHAR(32) NOT NULL DEFAULT 'HIGH',
    `status` VARCHAR(32) NOT NULL DEFAULT 'OPEN',
    `notificationLogId` VARCHAR(191) NULL,
    `shipmentId` VARCHAR(191) NULL,
    `trackingNumber` VARCHAR(191) NULL,
    `dedupeKey` VARCHAR(191) NULL,
    `summary` VARCHAR(500) NOT NULL,
    `detailsJson` JSON NULL,
    `occurrenceCount` INTEGER NOT NULL DEFAULT 1,
    `firstSeenAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `lastSeenAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `acknowledgedById` VARCHAR(191) NULL,
    `acknowledgedByName` VARCHAR(191) NULL,
    `acknowledgedAt` DATETIME(3) NULL,
    `resolvedById` VARCHAR(191) NULL,
    `resolvedByName` VARCHAR(191) NULL,
    `resolvedAt` DATETIME(3) NULL,
    `resolutionReason` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `WhatsAppOperationalAlert_dedupeKey_key`(`dedupeKey`),
    INDEX `WAOperationalAlert_status_sev_created_idx`(`status`, `severity`, `createdAt`),
    INDEX `WAOperationalAlert_type_status_created_idx`(`alertType`, `status`, `createdAt`),
    INDEX `WAOperationalAlert_log_idx`(`notificationLogId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 13. Create new indexes on ShipmentNotificationLog & WhatsAppEventRule
CREATE INDEX `ShipmentNotification_shipment_event_role_idx` ON `ShipmentNotificationLog`(`shipmentId`, `eventType`, `recipientRole`);

-- Guard ShipmentNotification_chatwoot_msg_idx (already created in 20260502150000_add_chatwoot_message_id)
SET @has_chatwoot_msg_idx = (
    SELECT COUNT(*)
    FROM INFORMATION_SCHEMA.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'ShipmentNotificationLog'
      AND INDEX_NAME = 'ShipmentNotification_chatwoot_msg_idx'
);
SET @sql = IF(
    @has_chatwoot_msg_idx = 0,
    'CREATE INDEX `ShipmentNotification_chatwoot_msg_idx` ON `ShipmentNotificationLog`(`chatwootMessageId`)',
    'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Drop legacy undocumented ShipmentNotification_unique_event if present (replaced by non-unique ShipmentNotification_shipment_event_role_idx + policy dedupeKey)
SET @has_legacy_unique_event = (
    SELECT COUNT(*)
    FROM INFORMATION_SCHEMA.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'ShipmentNotificationLog'
      AND INDEX_NAME = 'ShipmentNotification_unique_event'
);
SET @sql = IF(
    @has_legacy_unique_event > 0,
    'ALTER TABLE `ShipmentNotificationLog` DROP INDEX `ShipmentNotification_unique_event`',
    'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

CREATE INDEX `ShipmentNotification_provider_msg_idx` ON `ShipmentNotificationLog`(`providerMessageId`);
CREATE INDEX `ShipmentNotification_chatwoot_src_idx` ON `ShipmentNotificationLog`(`chatwootSourceId`);
CREATE INDEX `ShipmentNotification_notif_key_idx` ON `ShipmentNotificationLog`(`notificationKey`);
CREATE INDEX `ShipmentNotification_dedupe_key_idx` ON `ShipmentNotificationLog`(`dedupeKey`);
CREATE INDEX `ShipmentNotification_cat_status_created_idx` ON `ShipmentNotificationLog`(`messageCategory`, `status`, `createdAt`);
CREATE INDEX `ShipmentNotification_receipt_accepted_idx` ON `ShipmentNotificationLog`(`receiptState`, `acceptedAt`);
CREATE INDEX `ShipmentNotification_queue_lease_idx` ON `ShipmentNotificationLog`(`status`, `queuedDueAt`, `leaseExpiresAt`);
CREATE INDEX `ShipmentNotification_review_created_idx` ON `ShipmentNotificationLog`(`needsOperatorReview`, `createdAt`);
CREATE INDEX `ShipmentNotification_mismatch_created_idx` ON `ShipmentNotificationLog`(`senderMismatch`, `createdAt`);
CREATE INDEX `WhatsAppEventRule_config_cat_enabled_idx` ON `WhatsAppEventRule`(`configId`, `category`, `enabled`);

-- 14. Add Foreign Keys
ALTER TABLE `ShipmentNotificationLog`
    ADD CONSTRAINT `ShipmentNotificationLog_shipmentId_fkey`
    FOREIGN KEY (`shipmentId`) REFERENCES `Shipment`(`id`)
    ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `WhatsAppConfigRevision`
    ADD CONSTRAINT `WhatsAppConfigRevision_configId_fkey`
    FOREIGN KEY (`configId`) REFERENCES `WhatsAppConfig`(`id`)
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE `WhatsAppPolicyDecision`
    ADD CONSTRAINT `WhatsAppPolicyDecision_notificationLogId_fkey`
    FOREIGN KEY (`notificationLogId`) REFERENCES `ShipmentNotificationLog`(`id`)
    ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `WhatsAppDispatchAttempt`
    ADD CONSTRAINT `WhatsAppDispatchAttempt_notificationLogId_fkey`
    FOREIGN KEY (`notificationLogId`) REFERENCES `ShipmentNotificationLog`(`id`)
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE `WhatsAppDispatchAttempt`
    ADD CONSTRAINT `WhatsAppDispatchAttempt_fallbackApprovalId_fkey`
    FOREIGN KEY (`fallbackApprovalId`) REFERENCES `WhatsAppFallbackApproval`(`id`)
    ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `WhatsAppFallbackApproval`
    ADD CONSTRAINT `WhatsAppFallbackApproval_notificationLogId_fkey`
    FOREIGN KEY (`notificationLogId`) REFERENCES `ShipmentNotificationLog`(`id`)
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE `WhatsAppFallbackApproval`
    ADD CONSTRAINT `WhatsAppFallbackApproval_previousAttemptId_fkey`
    FOREIGN KEY (`previousAttemptId`) REFERENCES `WhatsAppDispatchAttempt`(`id`)
    ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `WhatsAppReceiptEvent`
    ADD CONSTRAINT `WhatsAppReceiptEvent_notificationLogId_fkey`
    FOREIGN KEY (`notificationLogId`) REFERENCES `ShipmentNotificationLog`(`id`)
    ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `WhatsAppAuditAccessLog`
    ADD CONSTRAINT `WhatsAppAuditAccessLog_notificationLogId_fkey`
    FOREIGN KEY (`notificationLogId`) REFERENCES `ShipmentNotificationLog`(`id`)
    ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `WhatsAppOperationalAlert`
    ADD CONSTRAINT `WhatsAppOperationalAlert_notificationLogId_fkey`
    FOREIGN KEY (`notificationLogId`) REFERENCES `ShipmentNotificationLog`(`id`)
    ON DELETE SET NULL ON UPDATE CASCADE;
