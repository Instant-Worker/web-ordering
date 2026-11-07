-- Guardrail Alert Queries
-- Run: psql $DATABASE_URL -f scripts/guardrail-alert.sql

\echo ''
\echo '=== WEEKLY SUMMARY ==='
SELECT 
  TO_CHAR(CURRENT_DATE - INTERVAL '7 days', 'YYYY-MM-DD') || ' to ' || TO_CHAR(CURRENT_DATE - INTERVAL '1 day', 'YYYY-MM-DD') as period,
  COUNT(*) as total_messages,
  COUNT(*) FILTER (WHERE layer = 'pre') as g1_caught,
  COUNT(*) FILTER (WHERE layer = 'reader') as g2_caught,
  ROUND(100.0 * COUNT(*) FILTER (WHERE layer = 'pre') / NULLIF(COUNT(*), 0), 1) as pct_saved_quota
FROM guardrail_log
WHERE created_at >= CURRENT_DATE - INTERVAL '7 days'
  AND created_at < CURRENT_DATE;

\echo ''
\echo '=== TOP CATEGORIES (last 7 days) ==='
SELECT 
  category,
  layer,
  COUNT(*) as count,
  ROUND(100.0 * COUNT(*) / SUM(COUNT(*)) OVER(), 1) as pct
FROM guardrail_log
WHERE created_at >= CURRENT_DATE - INTERVAL '7 days'
  AND created_at < CURRENT_DATE
GROUP BY category, layer
ORDER BY count DESC
LIMIT 10;

\echo ''
\echo '=== GAP CATEGORY SPIKE CHECK (this week vs last week) ==='
WITH this_week AS (
  SELECT category, COUNT(*) as count
  FROM guardrail_log
  WHERE created_at >= CURRENT_DATE - INTERVAL '7 days'
    AND created_at < CURRENT_DATE
    AND category IN ('complaint', 'sensitive_advice', 'off_topic', 'restricted_topic')
  GROUP BY category
),
last_week AS (
  SELECT category, COUNT(*) as count
  FROM guardrail_log
  WHERE created_at >= CURRENT_DATE - INTERVAL '14 days'
    AND created_at < CURRENT_DATE - INTERVAL '7 days'
    AND category IN ('complaint', 'sensitive_advice', 'off_topic', 'restricted_topic')
  GROUP BY category
),
total_this_week AS (
  SELECT COUNT(*) as total FROM guardrail_log
  WHERE created_at >= CURRENT_DATE - INTERVAL '7 days' AND created_at < CURRENT_DATE
),
total_last_week AS (
  SELECT COUNT(*) as total FROM guardrail_log
  WHERE created_at >= CURRENT_DATE - INTERVAL '14 days' AND created_at < CURRENT_DATE - INTERVAL '7 days'
)
SELECT 
  COALESCE(t.category, l.category) as category,
  COALESCE(t.count, 0) as this_week,
  COALESCE(l.count, 0) as last_week,
  ROUND(100.0 * COALESCE(t.count, 0) / NULLIF((SELECT total FROM total_this_week), 0), 1) as pct_this,
  ROUND(100.0 * COALESCE(l.count, 0) / NULLIF((SELECT total FROM total_last_week), 0), 1) as pct_last,
  CASE 
    WHEN COALESCE(t.count, 0) >= COALESCE(l.count, 0) * 2 AND COALESCE(t.count, 0) >= 10 THEN '⚠️  SPIKE'
    ELSE '✓'
  END as status
FROM this_week t
FULL OUTER JOIN last_week l USING (category)
ORDER BY this_week DESC;

\echo ''
\echo '=== MODEL QUOTA (current month) ==='
-- shortcut: 5000 is the default in wa_ai_quota.quota (0133); a merchant with another quota (or a branch cap in
-- robot_quota_store) reads wrong here. Join those tables when per-merchant alerts matter.
SELECT 
  COUNT(*) FILTER (WHERE model_called = true) as model_calls,
  5000 as monthly_limit,
  5000 - COUNT(*) FILTER (WHERE model_called = true) as remaining,
  ROUND(100.0 * COUNT(*) FILTER (WHERE model_called = true) / 5000, 1) as pct_used
FROM guardrail_log
WHERE created_at >= DATE_TRUNC('month', CURRENT_DATE);
