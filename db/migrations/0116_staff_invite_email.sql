-- Studio tells the inviter whether the invite email went out (#630 part c, ADR-092). The email is sent
-- best effort when the link is made; the link is still shown in Studio, so a failed or skipped send never
-- blocks an invite. These two columns only record what happened to the latest link of the invite:
-- 'sent' (the provider accepted it), 'failed' (the provider refused or could not be reached) or 'off'
-- (no email sender or no public https address to put in the link). Existing invites keep NULL, which
-- Studio shows as before: no word about email.
ALTER TABLE staff_invites
  ADD COLUMN email_status text CHECK (email_status IS NULL OR email_status IN ('sent', 'failed', 'off')),
  ADD COLUMN emailed_at timestamptz;
