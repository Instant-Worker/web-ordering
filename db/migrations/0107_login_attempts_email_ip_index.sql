-- Add index for per (email, IP) lockout query
CREATE INDEX IF NOT EXISTS login_attempts_email_ip_time ON login_attempts (email, ip, attempted_at DESC);
