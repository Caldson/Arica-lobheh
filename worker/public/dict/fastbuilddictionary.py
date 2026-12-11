import os
for i in ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z']:
    os.makedirs(f'{os.path.dirname(__file__)}/{i}', exist_ok=True)
"""
{
    "aa": "Arica Älobheh",
    "zh": "Chinese",
    "en": "English",
    "'s": "The Arica Älobheh appends 's (if it can't append 's, use null instead)" or null,
    "s'": "The Arica Älobheh appends s' (if it can't append s', use null instead)" or null,
    "'d": "The Arica Älobheh appends 'd (if it can't append 'd, use null instead)" or null,
    "'ve": "The Arica Älobheh appends 've (if it can't append 've, use null instead)" or null,
    "desc-zh": "Description in Chinese",
    "desc-en": "Description in English"
}
"""