-- AlterTable
ALTER TABLE `Shipment`
    ADD COLUMN `rateCardCost` DECIMAL(18, 4) NULL,
    ADD COLUMN `carrierQuotedCost` DECIMAL(18, 4) NULL,
    ADD COLUMN `carrierBilledCost` DECIMAL(18, 4) NULL,
    ADD COLUMN `costStatus` VARCHAR(191) NULL DEFAULT 'UNESTIMATED';
