-- AlterTable: Add gov_client to User.role enum (strictly additive)
ALTER TABLE `User` MODIFY COLUMN `role` ENUM('staff', 'admin', 'driver', 'accounting', 'manager', 'org_manager', 'org_agent', 'client', 'gov_client') NOT NULL DEFAULT 'org_agent';
