-- AlterTable: JournalEntryLine driverId
ALTER TABLE `JournalEntryLine`
    ADD COLUMN `driverId` VARCHAR(191) NULL;

CREATE INDEX `JELine_driver_idx` ON `JournalEntryLine`(`driverId`);

ALTER TABLE `JournalEntryLine`
    ADD CONSTRAINT `JournalEntryLine_driverId_fkey`
    FOREIGN KEY (`driverId`) REFERENCES `User`(`id`)
    ON DELETE SET NULL ON UPDATE CASCADE;

-- AlterTable: Invoice partial payment & void support
ALTER TABLE `Invoice`
    ADD COLUMN `amountPaid` DECIMAL(12, 3) NOT NULL DEFAULT 0,
    ADD COLUMN `remainingBalance` DECIMAL(12, 3) NOT NULL DEFAULT 0,
    ADD COLUMN `voidedAt` DATETIME(3) NULL,
    ADD COLUMN `voidReason` VARCHAR(191) NULL;

-- Backfill remainingBalance for existing non-paid, non-void invoices
UPDATE `Invoice`
SET `remainingBalance` = CASE
    WHEN `status` IN ('paid', 'void') THEN 0
    ELSE ROUND(`total`, 3)
END;

-- AlterTable: InvoiceLine re-invoicing support
ALTER TABLE `InvoiceLine`
    ADD COLUMN `isActive` BOOLEAN NOT NULL DEFAULT true,
    DROP INDEX `InvoiceLine_ledgerEntryId_key`,
    ADD INDEX `InvoiceLine_ledgerEntry_idx` (`ledgerEntryId`);

-- AlterTable: PaymentAllocation invoice link
ALTER TABLE `PaymentAllocation`
    ADD COLUMN `invoiceId` VARCHAR(191) NULL;

CREATE INDEX `Allocation_invoice_idx` ON `PaymentAllocation`(`invoiceId`);

ALTER TABLE `PaymentAllocation`
    ADD CONSTRAINT `PaymentAllocation_invoiceId_fkey`
    FOREIGN KEY (`invoiceId`) REFERENCES `Invoice`(`id`)
    ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateTable: CodHandoverBatch
CREATE TABLE `CodHandoverBatch` (
    `id` VARCHAR(191) NOT NULL,
    `batchNumber` VARCHAR(191) NOT NULL,
    `driverId` VARCHAR(191) NOT NULL,
    `deliveryRunId` VARCHAR(191) NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'PENDING_CASHIER',
    `expectedCashAmount` DECIMAL(12, 3) NOT NULL,
    `declaredCashAmount` DECIMAL(12, 3) NOT NULL,
    `verifiedCashAmount` DECIMAL(12, 3) NULL,
    `varianceAmount` DECIMAL(12, 3) NULL,
    `knetSlipTotal` DECIMAL(12, 3) NOT NULL DEFAULT 0,
    `knetSlipCount` INTEGER NOT NULL DEFAULT 0,
    `resolutionType` VARCHAR(191) NULL,
    `shipmentIds` JSON NULL,
    `notes` TEXT NULL,
    `requestedById` VARCHAR(191) NULL,
    `requestedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `verifiedById` VARCHAR(191) NULL,
    `verifiedAt` DATETIME(3) NULL,
    `journalEntryId` VARCHAR(191) NULL,

    UNIQUE INDEX `CodHandoverBatch_batchNumber_key`(`batchNumber`),
    INDEX `CodHandoverBatch_driver_status_idx`(`driverId`, `status`),
    INDEX `CodHandoverBatch_status_requested_idx`(`status`, `requestedAt`),
    INDEX `CodHandoverBatch_deliveryRun_idx`(`deliveryRunId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable: DriverVaultEntry
CREATE TABLE `DriverVaultEntry` (
    `id` VARCHAR(191) NOT NULL,
    `driverId` VARCHAR(191) NOT NULL,
    `shipmentId` VARCHAR(191) NULL,
    `deliveryRunId` VARCHAR(191) NULL,
    `handoverBatchId` VARCHAR(191) NULL,
    `journalEntryId` VARCHAR(191) NULL,
    `entryType` VARCHAR(191) NOT NULL,
    `sourceType` VARCHAR(191) NOT NULL,
    `amount` DECIMAL(12, 3) NOT NULL,
    `runningBalance` DECIMAL(12, 3) NOT NULL,
    `currency` VARCHAR(191) NOT NULL DEFAULT 'KWD',
    `notes` TEXT NULL,
    `createdById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `DriverVaultEntry_driver_idx`(`driverId`),
    INDEX `DriverVaultEntry_createdAt_idx`(`createdAt`),
    INDEX `DriverVaultEntry_handoverBatch_idx`(`handoverBatchId`),
    INDEX `DriverVaultEntry_shipment_idx`(`shipmentId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey: CodHandoverBatch
ALTER TABLE `CodHandoverBatch`
    ADD CONSTRAINT `CodHandoverBatch_driverId_fkey`
    FOREIGN KEY (`driverId`) REFERENCES `User`(`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE `CodHandoverBatch`
    ADD CONSTRAINT `CodHandoverBatch_deliveryRunId_fkey`
    FOREIGN KEY (`deliveryRunId`) REFERENCES `DeliveryRun`(`id`)
    ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `CodHandoverBatch`
    ADD CONSTRAINT `CodHandoverBatch_requestedById_fkey`
    FOREIGN KEY (`requestedById`) REFERENCES `User`(`id`)
    ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `CodHandoverBatch`
    ADD CONSTRAINT `CodHandoverBatch_verifiedById_fkey`
    FOREIGN KEY (`verifiedById`) REFERENCES `User`(`id`)
    ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `CodHandoverBatch`
    ADD CONSTRAINT `CodHandoverBatch_journalEntryId_fkey`
    FOREIGN KEY (`journalEntryId`) REFERENCES `JournalEntry`(`id`)
    ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey: DriverVaultEntry
ALTER TABLE `DriverVaultEntry`
    ADD CONSTRAINT `DriverVaultEntry_driverId_fkey`
    FOREIGN KEY (`driverId`) REFERENCES `User`(`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE `DriverVaultEntry`
    ADD CONSTRAINT `DriverVaultEntry_shipmentId_fkey`
    FOREIGN KEY (`shipmentId`) REFERENCES `Shipment`(`id`)
    ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `DriverVaultEntry`
    ADD CONSTRAINT `DriverVaultEntry_deliveryRunId_fkey`
    FOREIGN KEY (`deliveryRunId`) REFERENCES `DeliveryRun`(`id`)
    ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `DriverVaultEntry`
    ADD CONSTRAINT `DriverVaultEntry_handoverBatchId_fkey`
    FOREIGN KEY (`handoverBatchId`) REFERENCES `CodHandoverBatch`(`id`)
    ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `DriverVaultEntry`
    ADD CONSTRAINT `DriverVaultEntry_journalEntryId_fkey`
    FOREIGN KEY (`journalEntryId`) REFERENCES `JournalEntry`(`id`)
    ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `DriverVaultEntry`
    ADD CONSTRAINT `DriverVaultEntry_createdById_fkey`
    FOREIGN KEY (`createdById`) REFERENCES `User`(`id`)
    ON DELETE SET NULL ON UPDATE CASCADE;
