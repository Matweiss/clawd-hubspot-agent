-- HubSpot Agent Database Schema
-- Run this in Supabase SQL Editor

-- Pipeline cache (live deal data)
CREATE TABLE IF NOT EXISTS pipeline_cache (
  id text PRIMARY KEY,
  name text NOT NULL,
  stageId text NOT NULL,
  stageName text NOT NULL,
  amount numeric DEFAULT 0,
  closeDate date,
  lastActivity timestamptz,
  daysSinceActivity int DEFAULT 0,
  isStale boolean DEFAULT false,
  probability numeric DEFAULT 0,
  weightedAmount numeric DEFAULT 0,
  updatedAt timestamptz DEFAULT now()
);

-- Cache status tracking
CREATE TABLE IF NOT EXISTS cache_status (
  id text PRIMARY KEY,
  last_refresh timestamptz,
  deal_count int DEFAULT 0,
  error_message text
);

-- Forecast snapshots (historical forecasts)
CREATE TABLE IF NOT EXISTS forecast_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  timestamp timestamptz DEFAULT now(),
  totalUnweighted numeric DEFAULT 0,
  totalWeighted numeric DEFAULT 0,
  dealCount int DEFAULT 0,
  closingThisWeek jsonb DEFAULT '{}',
  closingThisMonth jsonb DEFAULT '{}',
  closingNext30Days jsonb DEFAULT '{}',
  byStage jsonb DEFAULT '{}'
);

-- Stale deals (needing attention)
CREATE TABLE IF NOT EXISTS stale_deals (
  id text PRIMARY KEY,
  name text NOT NULL,
  stageId text NOT NULL,
  stageName text NOT NULL,
  amount numeric DEFAULT 0,
  closeDate date,
  lastActivity timestamptz,
  daysSinceActivity int DEFAULT 0,
  daysStale int DEFAULT 0,
  recommendedAction text,
  updatedAt timestamptz DEFAULT now()
);

-- Contact-to-deal mapping
CREATE TABLE IF NOT EXISTS deal_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  contactName text,
  dealId text NOT NULL,
  dealName text,
  stage text,
  company text,
  updatedAt timestamptz DEFAULT now()
);

-- Indexes for performance
CREATE INDEX idx_pipeline_stage ON pipeline_cache(stageName);
CREATE INDEX idx_pipeline_closeDate ON pipeline_cache(closeDate);
CREATE INDEX idx_pipeline_stale ON pipeline_cache(isStale) WHERE isStale = true;
CREATE INDEX idx_forecast_time ON forecast_snapshots(timestamp DESC);
CREATE INDEX idx_stale_days ON stale_deals(daysStale DESC);
CREATE INDEX idx_deal_contacts_email ON deal_contacts(email);

-- Enable realtime
alter publication supabase_realtime add table pipeline_cache;
alter publication supabase_realtime add table stale_deals;
alter publication supabase_realtime add table forecast_snapshots;
