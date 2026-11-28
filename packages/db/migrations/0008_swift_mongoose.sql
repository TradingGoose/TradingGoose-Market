ALTER TABLE "cities" DROP CONSTRAINT "cities_pkey";--> statement-breakpoint
ALTER TABLE "countries" DROP CONSTRAINT "countries_pkey";--> statement-breakpoint
ALTER TABLE "currencies" DROP CONSTRAINT "currencies_pkey";--> statement-breakpoint
ALTER TABLE "exchanges" DROP CONSTRAINT "exchanges_pkey";--> statement-breakpoint
ALTER TABLE "listings" DROP CONSTRAINT "listings_pkey";--> statement-breakpoint
ALTER TABLE "markets" DROP CONSTRAINT "markets_pkey";--> statement-breakpoint
ALTER TABLE "time_zones" DROP CONSTRAINT "time_zones_pkey";--> statement-breakpoint
ALTER TABLE "cities" ADD PRIMARY KEY ("id");--> statement-breakpoint
ALTER TABLE "countries" ADD PRIMARY KEY ("id");--> statement-breakpoint
ALTER TABLE "currencies" ADD PRIMARY KEY ("id");--> statement-breakpoint
ALTER TABLE "exchanges" ADD PRIMARY KEY ("id");--> statement-breakpoint
ALTER TABLE "listings" ADD PRIMARY KEY ("id");--> statement-breakpoint
ALTER TABLE "markets" ADD PRIMARY KEY ("id");--> statement-breakpoint
ALTER TABLE "time_zones" ADD PRIMARY KEY ("id");--> statement-breakpoint
ALTER TABLE "market_api_usage_events" ADD COLUMN "stripe_subscription_id" text;--> statement-breakpoint
ALTER TABLE "user_stats" ADD COLUMN "granted_onboarding_allowance_usd" numeric DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "user_stats" ADD COLUMN "custom_usage_limit" numeric;--> statement-breakpoint
ALTER TABLE "user_stats" ADD COLUMN "custom_usage_limit_updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "user_stats" ADD COLUMN "billing_usage_notifications_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "user_stats" ADD COLUMN "email_preferences" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "market_api_usage_events" ADD CONSTRAINT "market_api_usage_events_funding_snapshot_check" CHECK ("market_api_usage_events"."stripe_subscription_id" is null or (length(btrim("market_api_usage_events"."stripe_subscription_id")) > 0
          and "market_api_usage_events"."key_class" = 'public' and "market_api_usage_events"."billing_mode" = 'enabled' and "market_api_usage_events"."billable_quantity" = 1));--> statement-breakpoint
ALTER TABLE "user_stats" ADD CONSTRAINT "user_stats_allowance_check" CHECK ("user_stats"."granted_onboarding_allowance_usd" >= 0 and "user_stats"."granted_onboarding_allowance_usd" < 'Infinity'::numeric and scale("user_stats"."granted_onboarding_allowance_usd") <= 9
          and ("user_stats"."custom_usage_limit" is null or ("user_stats"."custom_usage_limit" >= 0 and "user_stats"."custom_usage_limit" < 'Infinity'::numeric and scale("user_stats"."custom_usage_limit") <= 9)));