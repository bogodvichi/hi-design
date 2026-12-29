-- Apply before updating the community service. Existing versions stay unchanged.
ALTER TABLE public.community_plugin_versions
    ADD COLUMN IF NOT EXISTS design_notes text,
    ADD COLUMN IF NOT EXISTS design_write_hash text;
