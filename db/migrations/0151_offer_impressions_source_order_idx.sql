-- Every finished order looks up the offers linked to it (markLinkedImpressions); without this it scans the merchant's impressions.
CREATE INDEX crm_offer_impressions_source_order_idx ON crm_offer_impressions (source_order_id) WHERE source_order_id IS NOT NULL;
