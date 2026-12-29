#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Worker prediksi yang tetap hidup di antara permintaan.
Pembersihan teks dan modelnya sama persis dengan yang dievaluasi (python/text_model.py).

Protokol (satu JSON per baris):
- Masuk:  {"type": "predict", "training_data": [{"text", "label"}], "texts": [...]}
- Keluar: {"type": "result", "predictions": [{"label", "confidence"}]}
- {"type": "shutdown"} untuk berhenti
"""

import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'python'))

from text_model import predict_texts, preprocess_text, train_model


class IndonesianSentimentWorker:
    def __init__(self):
        self.pipeline = None
        self.trained_on = None
        self.ready_sent = False

    def train_model(self, training_data):
        self.trained_on = None
        texts, labels = [], []
        for item in training_data or []:
            if not isinstance(item, dict) or 'text' not in item or 'label' not in item:
                continue
            processed = preprocess_text(item['text'])
            if processed:
                texts.append(processed)
                labels.append(item['label'].strip().lower())

        if len(texts) < 3:
            raise ValueError(f"Insufficient training data: {len(texts)} samples")

        self.pipeline = train_model(texts, labels)
        self.trained_on = training_data

    def predict(self, texts):
        if self.trained_on is None:
            raise RuntimeError("Model not trained")
        return predict_texts(self.pipeline, texts)

    def process_message(self, message):
        """Process a single message"""
        try:
            msg_type = message.get('type')
            
            if msg_type == 'predict':
                training_data = message.get('training_data', [])
                texts = message.get('texts', [])
                
                if not texts:
                    return {"type": "error", "message": "No texts provided"}
                
                # Worker dipakai bergantian oleh banyak analisis: latih ulang
                # setiap kali data latihnya berbeda dari model yang tersimpan.
                if training_data != self.trained_on:
                    self.train_model(training_data)
                
                # Predict
                predictions = self.predict(texts)
                
                return {
                    "type": "result",
                    "predictions": predictions
                }
            
            elif msg_type == 'shutdown':
                return {"type": "shutdown"}
            
            else:
                return {"type": "error", "message": f"Unknown message type: {msg_type}"}
        
        except Exception as e:
            return {"type": "error", "message": str(e)}
    
    def run(self):
        """Main worker loop"""
        # Send ready message only once at startup
        if not self.ready_sent:
            print(json.dumps({"type": "ready"}), flush=True)
            self.ready_sent = True
        
        try:
            for line in sys.stdin:
                line = line.strip()
                if not line:
                    continue
                
                try:
                    message = json.loads(line)
                    response = self.process_message(message)
                    print(json.dumps(response), flush=True)
                    
                    if response.get('type') == 'shutdown':
                        break
                
                except json.JSONDecodeError as e:
                    error_response = {"type": "error", "message": f"Invalid JSON: {str(e)}"}
                    print(json.dumps(error_response), flush=True)
                except Exception as e:
                    error_response = {"type": "error", "message": str(e)}
                    print(json.dumps(error_response), flush=True)
        
        except KeyboardInterrupt:
            pass

if __name__ == '__main__':
    worker = IndonesianSentimentWorker()
    worker.run()
