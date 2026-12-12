-- Seleção de ofertas por destino de divulgação (ADR-024, #398). Só acrescenta a
-- tabela destination_offers: as colunas share_on_marketplace e share_on_portals
-- ficam como estão e passam a ser o ponto de partida dos destinos novos.
CREATE TABLE `destination_offers` (
	`destination_id` varchar(36) NOT NULL,
	`offer_id` varchar(36) NOT NULL,
	`shared` boolean NOT NULL,
	`changed_at` datetime(3) NOT NULL,
	CONSTRAINT `destination_offers_destination_id_offer_id_pk` PRIMARY KEY(`destination_id`,`offer_id`)
);
--> statement-breakpoint
ALTER TABLE `destination_offers` ADD CONSTRAINT `destination_offers_offer_id_offers_id_fk` FOREIGN KEY (`offer_id`) REFERENCES `offers`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `destination_offers_offer_id_idx` ON `destination_offers` (`offer_id`);--> statement-breakpoint
-- Cada destino continua com as mesmas ofertas: o que está desmarcado hoje fica
-- fora de cada marketplace ligado e do desligado que pode ser reconectado pela
-- origem ("redirect" ainda vai receber a dele na inicialização).
INSERT INTO `destination_offers` (`destination_id`, `offer_id`, `shared`, `changed_at`)
SELECT `marketplace_credentials`.`id`, `offers`.`id`, false, UTC_TIMESTAMP(3)
FROM `marketplace_credentials` CROSS JOIN `offers`
WHERE `offers`.`share_on_marketplace` = false
	AND (`marketplace_credentials`.`revoked_at` IS NULL
		OR `marketplace_credentials`.`origin` IS NOT NULL
		OR `marketplace_credentials`.`connected_via` = 'redirect');--> statement-breakpoint
-- E fora de cada portal ligado.
INSERT INTO `destination_offers` (`destination_id`, `offer_id`, `shared`, `changed_at`)
SELECT `portal_feed_keys`.`id`, `offers`.`id`, false, UTC_TIMESTAMP(3)
FROM `portal_feed_keys` CROSS JOIN `offers`
WHERE `offers`.`share_on_portals` = false AND `portal_feed_keys`.`revoked_at` IS NULL;
