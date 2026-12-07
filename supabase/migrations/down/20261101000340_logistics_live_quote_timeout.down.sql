-- down 340 · removes the live-quote budget setting (the code falls back to LIVE_TIMEOUT_MS)
delete from public.site_settings where key = 'logistics.live_quote_timeout_ms';
