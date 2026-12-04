CREATE TABLE `marketplace_connection_requests` (
	`id` varchar(36) NOT NULL,
	`state_hash` char(64) NOT NULL,
	`code_verifier` varchar(128) NOT NULL,
	`user_id` varchar(36) NOT NULL,
	`created_at` datetime(3) NOT NULL,
	`expires_at` datetime(3) NOT NULL,
	CONSTRAINT `marketplace_connection_requests_id` PRIMARY KEY(`id`),
	CONSTRAINT `marketplace_connection_requests_state_hash_unique` UNIQUE(`state_hash`)
);
--> statement-breakpoint
ALTER TABLE `marketplace_credentials` ADD `connected_via` varchar(16) DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE `marketplace_connection_requests` ADD CONSTRAINT `marketplace_connection_requests_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `marketplace_connection_requests_expires_at_idx` ON `marketplace_connection_requests` (`expires_at`);