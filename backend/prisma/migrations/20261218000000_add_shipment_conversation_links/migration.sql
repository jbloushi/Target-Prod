-- Migration: 20261218000000_add_shipment_conversation_links
-- Description: Additive ShipmentConversationLink table for per-party (sender/receiver) canonical Chatwoot Inbox 2 conversation binding.
-- Target Engine: MySQL 8.0+ (InnoDB)
-- Safety: Strictly additive. Never drops or alters existing audit/notification tables.

CREATE TABLE IF NOT EXISTS `ShipmentConversationLink` (
    `id` VARCHAR(191) NOT NULL,
    `shipmentId` VARCHAR(191) NOT NULL,
    `trackingNumber` VARCHAR(191) NOT NULL,
    `partyRole` VARCHAR(32) NOT NULL,
    `chatwootAccountId` VARCHAR(64) NOT NULL,
    `chatwootInboxId` VARCHAR(64) NOT NULL,
    `chatwootContactId` VARCHAR(191) NULL,
    `chatwootConversationId` VARCHAR(191) NOT NULL,
    `recipientPhoneHash` VARCHAR(64) NOT NULL,
    `recipientPhoneMasked` VARCHAR(64) NULL,
    `recipientName` VARCHAR(191) NULL,
    `lastMessageAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `ShipConvLink_ship_role_inbox_uq`(`shipmentId`, `partyRole`, `chatwootInboxId`),
    INDEX `ShipConvLink_phone_inbox_idx`(`recipientPhoneHash`, `chatwootInboxId`, `updatedAt`),
    INDEX `ShipConvLink_conv_idx`(`chatwootConversationId`),
    INDEX `ShipConvLink_tracking_role_idx`(`trackingNumber`, `partyRole`),
    INDEX `ShipConvLink_contact_inbox_idx`(`chatwootContactId`, `chatwootInboxId`),
    PRIMARY KEY (`id`),
    CONSTRAINT `ShipmentConversationLink_shipmentId_fkey` FOREIGN KEY (`shipmentId`) REFERENCES `Shipment`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
