UPDATE site_settings
SET footer_json = replace(footer_json, '"note":"MADE WITH CARE"', '"note":"DESIGNED WITH AI"'),
    updated_at = CURRENT_TIMESTAMP
WHERE id = 'site'
  AND footer_json LIKE '%"note":"MADE WITH CARE"%';
