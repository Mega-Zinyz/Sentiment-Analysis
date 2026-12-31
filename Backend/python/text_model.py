"""
Pembersihan teks dan model yang dipakai bersama oleh:
  - python/sentiment_analysis_batch.py      (evaluasi)
  - utils/sentiment_worker_indonesian.py    (prediksi)

Keduanya wajib memakai modul ini supaya angka evaluasi benar-benar milik
model yang menghasilkan prediksi untuk pengguna.
"""

import json
import os
import re
from functools import lru_cache

import numpy as np
import spacy
from Sastrawi.Stemmer.StemmerFactory import StemmerFactory
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.naive_bayes import ComplementNB
from sklearn.pipeline import Pipeline

try:
    nlp = spacy.load("xx_ent_wiki_sm")
except OSError:
    raise OSError(
        "spaCy model 'xx_ent_wiki_sm' tidak ditemukan. "
        "Jalankan: python -m spacy download xx_ent_wiki_sm"
    )

stemmer = StemmerFactory().create_stemmer()

MODEL_NAME = 'ComplementNB+balanced_weight'

_DATA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data')


def _load_rules(name):
    """Aturan bahasa di folder data, dipakai juga oleh pelabelan InSet (utils/insetScore.js)."""
    with open(os.path.join(_DATA_DIR, name), encoding='utf-8') as file:
        return json.load(file)


_RULES = _load_rules('negation.json')
NEGATORS = _RULES['negators']
FILLERS = set(_RULES['fillers'])
NOT_NEGATION = set(_RULES['notNegation'])
MAX_FILLERS = _RULES['maxFillers']

_STOPWORDS = _load_rules('stopwords.json')
INDONESIAN_STOPWORDS = set(_STOPWORDS['umum']) | set(_STOPWORDS['tambahan'])


@lru_cache(maxsize=50000)
def _stem(word):
    return stemmer.stem(word)


def _find_target(tokens, index):
    """Posisi kata yang dinegasikan oleh kata di `index`, atau None."""
    nxt = index + 1
    while nxt - index <= MAX_FILLERS and nxt < len(tokens) and tokens[nxt] in FILLERS:
        nxt += 1
    if nxt >= len(tokens) or not tokens[nxt][0].isalpha():
        return None
    return None if tokens[nxt] in FILLERS or tokens[nxt] in NEGATORS else nxt


def _negated_positions(tokens):
    """Posisi kata yang disangkal, misalnya "bagus" pada "tidak terlalu bagus"."""
    positions = set()
    for i, token in enumerate(tokens):
        if token not in NEGATORS:
            continue
        following = tokens[i + 1] if i + 1 < len(tokens) else ''
        if f'{NEGATORS[token]} {following}' in NOT_NEGATION:
            continue
        target = _find_target(tokens, i)
        if target is not None:
            positions.add(target)
    return positions


@lru_cache(maxsize=50000)
def preprocess_text(text):
    """
    Bersihkan, pecah jadi kata (spaCy), buang stopword, lalu stemming (Sastrawi).
    Kata yang disangkal diberi awalan: "tidak bagus" menjadi "tidak_bagus",
    sehingga model membedakannya dari "bagus".
    """
    if not isinstance(text, str) or not text:
        return ""
    text = text.lower()
    text = re.sub(r'http\S+|www\S+|https\S+', '', text)
    text = re.sub(r'@\w+|#\w+', '', text)
    text = re.sub(r'\brt\b', '', text)
    text = re.sub(r'\s+', ' ', text).strip()

    # make_doc hanya memecah kata; model NER spaCy tidak dibutuhkan di sini.
    tokens = [token for token in nlp.make_doc(text) if not token.is_space]
    negated = _negated_positions([token.text for token in tokens])

    words = []
    for i, token in enumerate(tokens):
        word = token.text
        if token.is_punct or token.like_num or len(word) <= 2 or word in INDONESIAN_STOPWORDS:
            continue
        stem = re.sub(r'[^a-zA-Z\s]', '', _stem(word)).strip()
        if stem:
            words.append(f'tidak_{stem}' if i in negated else stem)
    return re.sub(r'\s+', ' ', ' '.join(words))


def build_vectorizer():
    return TfidfVectorizer(
        max_features=5000,
        stop_words=sorted(INDONESIAN_STOPWORDS),
        ngram_range=(1, 2),
        lowercase=True,
        strip_accents='unicode',
        token_pattern=r'\b[a-zA-Z][a-zA-Z0-9_]*\b'
    )


def balanced_weights(labels):
    """Bobot per sampel supaya kelas yang sedikit (biasanya netral) tidak terabaikan."""
    classes, counts = np.unique(labels, return_counts=True)
    weight = dict(zip(classes, len(labels) / (len(classes) * counts)))
    return np.array([weight[label] for label in labels])


def train_model(texts, labels):
    """Latih model utama. `texts` sudah melewati preprocess_text."""
    model = Pipeline([
        ('tfidf', build_vectorizer()),
        ('classifier', ComplementNB(alpha=1.0))
    ])
    model.fit(texts, labels, classifier__sample_weight=balanced_weights(labels))
    return model


def predict_texts(model, texts):
    """Prediksi teks mentah. Teks yang kosong setelah dibersihkan dianggap netral."""
    processed = [preprocess_text(text) for text in texts]
    filled = [text for text in processed if text]
    probabilities = iter(model.predict_proba(filled)) if filled else iter(())
    predictions = iter(model.predict(filled)) if filled else iter(())
    return [
        {'label': str(next(predictions)), 'confidence': round(float(max(next(probabilities))), 4)}
        if text else {'label': 'neutral', 'confidence': 0.33}
        for text in processed
    ]
