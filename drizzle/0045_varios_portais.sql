-- Vários portais, com um endereço por portal (ADR-024, #320). Só acrescenta
-- colunas: o endereço ligado vira o primeiro portal, chamado "Portais", e
-- continua valendo, porque a chave dele sai do mesmo id de antes.
ALTER TABLE `portal_feed_keys` ADD `name` varchar(100) DEFAULT 'Portais' NOT NULL;--> statement-breakpoint
ALTER TABLE `portal_feed_keys` ADD `key_id` varchar(36);--> statement-breakpoint
UPDATE `portal_feed_keys` SET `key_id` = `id` WHERE `key_id` IS NULL;--> statement-breakpoint
-- Antes, só a linha ligada mais nova valia. Se sobrou outra sem revogação (duas
-- trocas ao mesmo tempo), ela é encerrada, para o endereço trocado não voltar.
UPDATE `portal_feed_keys` AS `old`
JOIN (
	SELECT `id` FROM `portal_feed_keys` WHERE `revoked_at` IS NULL ORDER BY `created_at` DESC LIMIT 1
) AS `current` ON `old`.`id` <> `current`.`id`
SET `old`.`revoked_at` = UTC_TIMESTAMP(3)
WHERE `old`.`revoked_at` IS NULL;
