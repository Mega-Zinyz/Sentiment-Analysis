"""Pengujian pembersihan teks dan model yang dipakai bersama."""

import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'utils'))

from sentiment_analysis_batch import BatchSentimentAnalyzer
from sentiment_worker_indonesian import IndonesianSentimentWorker
from text_model import preprocess_text


class TestNegation(unittest.TestCase):

    def test_kata_disangkal_ditandai(self):
        self.assertEqual(preprocess_text('pelayanan tidak bagus'), 'layan tidak_bagus')
        self.assertEqual(preprocess_text('pelayanan gak bisa bagus'), 'layan tidak_bagus')

    def test_tanda_baca_menghentikan_negasi(self):
        self.assertEqual(preprocess_text('tidak, bagus'), 'bagus')

    def test_tidak_hanya_bukan_negasi(self):
        self.assertNotIn('tidak_', preprocess_text('tidak hanya bagus'))

    def test_teks_kosong(self):
        self.assertEqual(preprocess_text(None), '')
        self.assertEqual(preprocess_text('tidak ada'), '')


class TestSameModel(unittest.TestCase):

    def test_prediksi_sama_dengan_model_yang_dievaluasi(self):
        data = [
            {'text': 'makanan enak lezat', 'label': 'positive'},
            {'text': 'makanan tidak enak', 'label': 'negative'},
            {'text': 'jadwal kereta pagi', 'label': 'neutral'},
        ] * 5
        texts = ['makanan enak', 'tidak enak', 'jadwal kereta', '']

        batch = BatchSentimentAnalyzer()
        batch.train(data)
        worker = IndonesianSentimentWorker()
        response = worker.process_message({'type': 'predict', 'training_data': data, 'texts': texts})

        expected = [(p['label'].lower(), p['confidence']) for p in batch.predict(texts)]
        self.assertEqual([(p['label'], p['confidence']) for p in response['predictions']], expected)
        self.assertEqual([label for label, _ in expected], ['positive', 'negative', 'neutral', 'neutral'])


if __name__ == '__main__':
    unittest.main()
