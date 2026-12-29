"""Pengujian worker prediksi: model harus mengikuti data latih yang dikirim."""

import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'utils'))

from sentiment_worker_indonesian import IndonesianSentimentWorker


def training_data(good, bad):
    return [
        {'text': 'makanan enak lezat', 'label': good},
        {'text': 'pelayanan buruk lambat', 'label': bad},
        {'text': 'jadwal kereta pagi', 'label': 'neutral'},
    ] * 5


def predict(worker, data):
    response = worker.process_message({'type': 'predict', 'training_data': data, 'texts': ['makanan enak']})
    return response['predictions'][0]['label']


class TestWorkerTraining(unittest.TestCase):

    def test_retrains_when_training_data_changes(self):
        worker = IndonesianSentimentWorker()
        self.assertEqual(predict(worker, training_data('positive', 'negative')), 'positive')
        self.assertEqual(predict(worker, training_data('negative', 'positive')), 'negative')

    def test_reuses_model_for_same_training_data(self):
        worker = IndonesianSentimentWorker()
        predict(worker, training_data('positive', 'negative'))
        model = worker.pipeline
        predict(worker, training_data('positive', 'negative'))
        self.assertIs(worker.pipeline, model)

    def test_failed_training_does_not_reuse_previous_model(self):
        worker = IndonesianSentimentWorker()
        predict(worker, training_data('positive', 'negative'))
        response = worker.process_message({'type': 'predict', 'training_data': [], 'texts': ['makanan enak']})
        self.assertEqual(response['type'], 'error')


if __name__ == '__main__':
    unittest.main()
