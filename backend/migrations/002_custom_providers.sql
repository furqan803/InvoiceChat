ALTER TABLE api_keys DROP CONSTRAINT api_keys_provider_check;
ALTER TABLE api_keys ADD CONSTRAINT api_keys_provider_check
  CHECK (provider IN ('openai', 'anthropic', 'gemini', 'deepseek', 'custom'));
ALTER TABLE api_keys ADD COLUMN base_url text;
ALTER TABLE api_keys ADD COLUMN default_model text;
ALTER TABLE api_keys ADD COLUMN default_purpose text
  CHECK (default_purpose IN ('chat', 'vision', 'embedding'));
ALTER TABLE api_keys ADD CONSTRAINT api_keys_custom_url_check
  CHECK ((provider = 'custom') = (base_url IS NOT NULL));
