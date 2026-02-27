/**
 * HubSpot Agent - CRM Data Specialist
 * Caches pipeline, calculates forecasts, detects stale deals
 */

const { createClient } = require('@supabase/supabase-js');

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const HUBSPOT_TOKEN = process.env.HUBSPOT_TOKEN;
const HUBSPOT_OWNER_ID = '728033696';

// Stage definitions
const STAGES = {
  QUALIFICATION: 'c9e227ad-c38d-4922-9501-fc2053229be9',
  DISCOVERY: '997831554',
  EVALUATION: 'eb3b0309-9555-4de9-bdec-b653a0a1efeb',
  CONFIRMATION: '94890f5c-dbc4-4c28-865c-fc032a485684',
  NEGOTIATION: '17b10f58-1abb-447b-a8bc-c7965662690d'
};

const STAGE_NAMES = {
  [STAGES.QUALIFICATION]: 'Qualification',
  [STAGES.DISCOVERY]: 'Discovery',
  [STAGES.EVALUATION]: 'Evaluation',
  [STAGES.CONFIRMATION]: 'Confirmation',
  [STAGES.NEGOTIATION]: 'Negotiation'
};

const STAGE_PROBABILITY = {
  [STAGES.QUALIFICATION]: 0.10,
  [STAGES.DISCOVERY]: 0.25,
  [STAGES.EVALUATION]: 0.40,
  [STAGES.CONFIRMATION]: 0.65,
  [STAGES.NEGOTIATION]: 0.80
};

const STALE_DAYS = {
  [STAGES.QUALIFICATION]: 7,
  [STAGES.DISCOVERY]: 5,
  [STAGES.EVALUATION]: 4,
  [STAGES.CONFIRMATION]: 4,
  [STAGES.NEGOTIATION]: 3
};

class HubSpotAgent {
  constructor() {
    this.baseUrl = 'https://api.hubapi.com/crm/v3/objects/deals/search';
  }

  async refreshCache() {
    console.log('🔄 Refreshing HubSpot cache...');
    const startTime = Date.now();

    try {
      const deals = await this.fetchActiveDeals();
      const processed = await this.processDeals(deals);
      
      // Store in Supabase
      await this.storeCache(processed);
      
      // Calculate forecasts
      const forecasts = this.calculateForecasts(processed);
      await this.storeForecasts(forecasts);
      
      // Detect stale deals
      const stale = this.detectStaleDeals(processed);
      await this.storeStaleDeals(stale);

      const duration = Date.now() - startTime;
      console.log(`✅ Cache refreshed: ${processed.length} deals in ${duration}ms`);
      
      await this.logActivity('Cache refresh completed', { 
        dealCount: processed.length,
        duration 
      });

      return { success: true, count: processed.length };

    } catch (error) {
      console.error('❌ Cache refresh failed:', error.message);
      await this.logActivity('Cache refresh failed', { error: error.message }, 'error');
      return { success: false, error: error.message };
    }
  }

  async fetchActiveDeals() {
    const filterPayload = {
      filterGroups: Object.values(STAGES).map(stageId => ({
        filters: [
          { propertyName: 'hubspot_owner_id', operator: 'EQ', value: HUBSPOT_OWNER_ID },
          { propertyName: 'dealstage', operator: 'EQ', value: stageId }
        ]
      })),
      properties: [
        'dealname', 'dealstage', 'amount', 'closedate',
        'notes_last_updated', 'hs_lastmodifieddate',
        'hubspot_owner_id', 'num_associated_contacts'
      ],
      limit: 100
    };

    const response = await fetch(this.baseUrl, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${HUBSPOT_TOKEN}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(filterPayload)
    });

    if (!response.ok) {
      throw new Error(`HubSpot API error: ${response.status}`);
    }

    const data = await response.json();
    return data.results || [];
  }

  async processDeals(deals) {
    return deals.map(deal => {
      const props = deal.properties;
      const stageId = props.dealstage;
      const lastActivity = props.notes_last_updated || props.hs_lastmodifieddate;
      const daysSinceActivity = lastActivity 
        ? Math.floor((Date.now() - new Date(lastActivity).getTime()) / (1000 * 60 * 60 * 24))
        : 999;

      return {
        id: deal.id,
        name: props.dealname,
        stageId: stageId,
        stageName: STAGE_NAMES[stageId] || stageId,
        amount: parseFloat(props.amount || 0),
        closeDate: props.closedate,
        lastActivity: lastActivity,
        daysSinceActivity: daysSinceActivity,
        isStale: daysSinceActivity > (STALE_DAYS[stageId] || 7),
        probability: STAGE_PROBABILITY[stageId] || 0,
        weightedAmount: parseFloat(props.amount || 0) * (STAGE_PROBABILITY[stageId] || 0),
        updatedAt: new Date()
      };
    });
  }

  async storeCache(deals) {
    // Clear old cache
    await supabase.from('pipeline_cache').delete().neq('id', 'placeholder');
    
    // Insert new data
    if (deals.length > 0) {
      const { error } = await supabase.from('pipeline_cache').insert(deals);
      if (error) throw error;
    }

    // Update timestamp
    await supabase.from('cache_status').upsert({
      id: 'hubspot',
      last_refresh: new Date(),
      deal_count: deals.length
    });
  }

  calculateForecasts(deals) {
    const now = new Date();
    const weekFromNow = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    const thirtyDaysFromNow = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

    const closingThisWeek = deals.filter(d => d.closeDate && new Date(d.closeDate) <= weekFromNow);
    const closingThisMonth = deals.filter(d => d.closeDate && new Date(d.closeDate) <= monthEnd);
    const closingNext30Days = deals.filter(d => d.closeDate && new Date(d.closeDate) <= thirtyDaysFromNow);

    const totalWeighted = deals.reduce((sum, d) => sum + d.weightedAmount, 0);
    const totalUnweighted = deals.reduce((sum, d) => sum + d.amount, 0);

    return {
      timestamp: new Date(),
      totalUnweighted,
      totalWeighted,
      dealCount: deals.length,
      closingThisWeek: {
        count: closingThisWeek.length,
        value: closingThisWeek.reduce((sum, d) => sum + d.amount, 0),
        deals: closingThisWeek
      },
      closingThisMonth: {
        count: closingThisMonth.length,
        value: closingThisMonth.reduce((sum, d) => sum + d.amount, 0),
        weighted: closingThisMonth.reduce((sum, d) => sum + d.weightedAmount, 0),
        deals: closingThisMonth
      },
      closingNext30Days: {
        count: closingNext30Days.length,
        value: closingNext30Days.reduce((sum, d) => sum + d.amount, 0),
        weighted: closingNext30Days.reduce((sum, d) => sum + d.weightedAmount, 0)
      },
      byStage: this.groupByStage(deals)
    };
  }

  groupByStage(deals) {
    const grouped = {};
    Object.values(STAGES).forEach(stageId => {
      grouped[STAGE_NAMES[stageId]] = {
        count: 0,
        value: 0,
        weighted: 0,
        deals: []
      };
    });

    deals.forEach(deal => {
      const stageName = deal.stageName;
      if (grouped[stageName]) {
        grouped[stageName].count++;
        grouped[stageName].value += deal.amount;
        grouped[stageName].weighted += deal.weightedAmount;
        grouped[stageName].deals.push(deal);
      }
    });

    return grouped;
  }

  async storeForecasts(forecasts) {
    await supabase.from('forecast_snapshots').insert(forecasts);
  }

  detectStaleDeals(deals) {
    return deals
      .filter(d => d.isStale)
      .map(d => ({
        ...d,
        daysStale: d.daysSinceActivity,
        recommendedAction: this.getRecommendedAction(d)
      }))
      .sort((a, b) => b.daysStale - a.daysStale);
  }

  getRecommendedAction(deal) {
    if (deal.daysSinceActivity > 14) return 'Call immediately';
    if (deal.daysSinceActivity > 10) return 'Send follow-up email';
    if (deal.stageName === 'Negotiation') return 'Schedule closing call';
    if (deal.stageName === 'Qualification') return 'Send value proposition';
    return 'Check in';
  }

  async storeStaleDeals(staleDeals) {
    // Clear old stale deals
    await supabase.from('stale_deals').delete().neq('id', 'placeholder');
    
    if (staleDeals.length > 0) {
      await supabase.from('stale_deals').insert(staleDeals);
    }
  }

  // API methods for Work Agent
  async getPipelineSummary() {
    const { data: deals } = await supabase.from('pipeline_cache').select('*');
    const { data: status } = await supabase.from('cache_status').select('*').eq('id', 'hubspot').single();
    
    return {
      deals: deals || [],
      total: deals?.reduce((sum, d) => sum + d.amount, 0) || 0,
      weighted: deals?.reduce((sum, d) => sum + d.weightedAmount, 0) || 0,
      count: deals?.length || 0,
      lastUpdated: status?.last_refresh
    };
  }

  async getDealsClosingThisWeek() {
    const { data: forecast } = await supabase
      .from('forecast_snapshots')
      .select('*')
      .order('timestamp', { ascending: false })
      .limit(1)
      .single();
    
    return forecast?.closingThisWeek || { count: 0, value: 0, deals: [] };
  }

  async getStaleDeals() {
    const { data } = await supabase.from('stale_deals').select('*').order('daysStale', { ascending: false });
    return data || [];
  }

  async getForecast(period = 'month') {
    const { data: forecast } = await supabase
      .from('forecast_snapshots')
      .select('*')
      .order('timestamp', { ascending: false })
      .limit(1)
      .single();
    
    if (!forecast) return null;
    
    if (period === 'week') return forecast.closingThisWeek;
    if (period === '30days') return forecast.closingNext30Days;
    return forecast.closingThisMonth;
  }

  async logActivity(action, details, status = 'info') {
    await supabase.from('clawd_logs').insert({
      agent: 'hubspot-agent',
      action,
      status,
      details,
      created_at: new Date()
    });
  }
}

// Run if called directly
if (require.main === module) {
  const agent = new HubSpotAgent();
  agent.refreshCache().then(() => {
    console.log('✅ HubSpot Agent cache refresh complete');
    process.exit(0);
  }).catch(err => {
    console.error('❌ Fatal error:', err);
    process.exit(1);
  });
}

module.exports = HubSpotAgent;
