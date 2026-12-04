CREATE TABLE `news_reads` (
	`user_id` varchar(36) NOT NULL,
	`item_id` varchar(64) NOT NULL,
	`read_at` datetime(3) NOT NULL,
	CONSTRAINT `news_reads_user_id_item_id_pk` PRIMARY KEY(`user_id`,`item_id`)
);
--> statement-breakpoint
ALTER TABLE `news_reads` ADD CONSTRAINT `news_reads_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;