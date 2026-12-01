-- CreateTable: RateCard
CREATE TABLE `RateCard` (
    `id` VARCHAR(191) NOT NULL,
    `code` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `currency` VARCHAR(191) NOT NULL DEFAULT 'KWD',
    `pricingMode` VARCHAR(191) NOT NULL DEFAULT 'SELLING_PRICE',
    `status` ENUM('DRAFT', 'PUBLISHED', 'ARCHIVED') NOT NULL DEFAULT 'DRAFT',
    `isSystem` BOOLEAN NOT NULL DEFAULT false,
    `version` INTEGER NOT NULL DEFAULT 1,
    `notes` TEXT NULL,
    `sections` JSON NOT NULL,
    `createdById` VARCHAR(191) NULL,
    `updatedById` VARCHAR(191) NULL,
    `publishedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `RateCard_code_key`(`code`),
    INDEX `RateCard_status_idx`(`status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable: RateCardAssignment
CREATE TABLE `RateCardAssignment` (
    `id` VARCHAR(191) NOT NULL,
    `rateCardId` VARCHAR(191) NOT NULL,
    `organizationId` VARCHAR(191) NULL,
    `userId` VARCHAR(191) NULL,
    `assignedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `RateCardAssignment_organizationId_key`(`organizationId`),
    UNIQUE INDEX `RateCardAssignment_userId_key`(`userId`),
    INDEX `RateCardAssignment_rateCard_idx`(`rateCardId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable: RateCardRevision
CREATE TABLE `RateCardRevision` (
    `id` VARCHAR(191) NOT NULL,
    `rateCardId` VARCHAR(191) NOT NULL,
    `version` INTEGER NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `currency` VARCHAR(191) NOT NULL DEFAULT 'KWD',
    `pricingMode` VARCHAR(191) NOT NULL DEFAULT 'SELLING_PRICE',
    `notes` TEXT NULL,
    `sections` JSON NOT NULL,
    `summary` TEXT NULL,
    `pushedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `RateCardRevision_card_created_idx`(`rateCardId`, `createdAt`),
    UNIQUE INDEX `RateCardRevision_rateCardId_version_key`(`rateCardId`, `version`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `RateCardAssignment` ADD CONSTRAINT `RateCardAssignment_rateCardId_fkey` FOREIGN KEY (`rateCardId`) REFERENCES `RateCard`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `RateCardAssignment` ADD CONSTRAINT `RateCardAssignment_organizationId_fkey` FOREIGN KEY (`organizationId`) REFERENCES `Organization`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `RateCardAssignment` ADD CONSTRAINT `RateCardAssignment_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `RateCardRevision` ADD CONSTRAINT `RateCardRevision_rateCardId_fkey` FOREIGN KEY (`rateCardId`) REFERENCES `RateCard`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
