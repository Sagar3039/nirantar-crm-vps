-- AI spell check (docs/vps/AI_ASSIST.md, "Spell check"): one dictionary document per sub-account (id = sub-account id)
-- with the words people added from the composer ("Add to dictionary"). Checked texts are never stored: results are
-- cached in the API process's memory only.
SELECT crm_docstore_create('app_ai_spell_dictionary', 'ai_spell_dictionary');
