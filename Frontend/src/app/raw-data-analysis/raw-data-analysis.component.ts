import { Component, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { Subscription } from 'rxjs';
import { DataCleaningComponent } from './data-cleaning/data-cleaning.component';
import { StatusLabelPipe } from '../shared/status-label.pipe';
import { CommonModule } from '@angular/common';
import { FormsModule, ReactiveFormsModule, FormBuilder, FormGroup, Validators } from '@angular/forms';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Router, ActivatedRoute } from '@angular/router';
import { AuthService } from '../services/auth.service';
import { environment } from '../../environments/environment';

interface RawDataSession {
  session_id: string;
  session_name?: string;
  total_items: number;
  labeled_items: number;
  predicted_items: number;
  status: string;
  analysis_type?: string;
  can_analyze: boolean;
  created_at: string;
  updated_at: string;
  library_id?: number;
  library_name?: string;
}

interface LabelingData {
  id: number;
  clean_text: string;
  raw_data: string;
  timestamp_extracted?: string;
  username_extracted?: string;
}

@Component({
  selector: 'app-raw-data-analysis',
  standalone: true,
  imports: [CommonModule, FormsModule, ReactiveFormsModule, StatusLabelPipe, DataCleaningComponent],
  templateUrl: './raw-data-analysis.component.html',
  styleUrls: ['./raw-data-analysis.component.css']
})
export class RawDataAnalysisComponent implements OnInit, OnDestroy {
  // UI State
  analysisMode: 'choose' | 'crawler' | 'upload-file' = 'choose';
  currentStep: 'upload' | 'method-selection' | 'inset' | 'library-selection' | 'labeling' | 'analyzing' | 'results' = 'upload';
  analysisMethod: 'inset' | 'library' | 'manual' | null = null;
  
  // Forms
  uploadForm: FormGroup;
  
  // Word Library Selection
  wordLibraries: any[] = [];
  selectedLibraryId: number | null = null;
  newLibraryName: string = '';
  newLibraryDescription: string = '';
  librarySelectionMode: 'existing' | 'new' = 'existing';
  importingToLibrary = false;

  // Train/Test Split
  testSplit: number = 0.2; // default 80/20
  resettingLabels = false;
  
  // Data
  sessions: RawDataSession[] = [];
  currentSession: RawDataSession | null = null;
  labelingData: LabelingData[] = [];
  
  // Data viewer
  viewingDataSession: RawDataSession | null = null;
  viewingDataList: any[] = [];
  dataCurrentPage: number = 1;
  dataTotalPages: number = 1;
  dataPageSize: number = 50;
  loadingData: boolean = false;
  
  // CRUD editing
  editingItemId: number | null = null;
  editingItemText: string = '';
  
  // File upload
  selectedFile: File | null = null;

  // Utility methods for template
  Math = Math;
  
  // Labeling progress — minPerClass is updated from backend based on dataset size
  minPerClass = 5;
  labelingProgress = {
    positive: 0,
    negative: 0,
    neutral: 0,
    needed: { positive: 5, negative: 5, neutral: 5 }
  };
  
  // Analysis progress
  analysisProgress = {
    isActive: false,
    progressKey: '',
    status: 'idle', // idle, processing, completed, error
    totalItems: 0,
    processedItems: 0,
    currentBatch: 0,
    totalBatches: 0,
    libraryName: '',
    sentimentCounts: { positive: 0, negative: 0, neutral: 0 },
    startTime: null as Date | null,
    completedAt: null as Date | null,
    error: ''
  };
  
  analysisResults: any = null;
  progressInterval: any = null;
  private refreshInterval: any = null;
  
  // Loading states
  loading = {
    upload: false,
    sessions: false,
    labeling: false
  };
  
  // Error handling
  error: string = '';
  success: string = '';

  // ── InSet auto-labeling state ─────────────────────────────────────────────
  insetStatus: 'idle' | 'loading' | 'done' | 'error' = 'idle';
  insetDistribution: { Positive: number; Negative: number; Neutral: number } | null = null;
  insetCoverage: { withMatches: number; noMatches: number; matchRate: string } | null = null;
  insetTotal = 0;
  insetLexiconSize = 0;
  neutralMin = -0.5;
  neutralMax = 0.5;
  relabelLoading = false;

  // ── Official evaluation metrics (from Python 20% held-out test split) ─────
  officialTestMetrics: any | null = null;          // ComplementNB + sample_weight (PRIMARY)
  officialBaselineMetrics: any | null = null;      // MultinomialNB baseline (for thesis comparison)
  officialTrainingMetrics: any | null = null;
  analysisIsInsetMode = false;

  // ── Parameters used in the last/loaded analysis (for display in results) ──
  usedTestSplit: number = 0.2;
  usedNeutralMin: number | null = null;
  usedNeutralMax: number | null = null;

  private apiUrl = environment.apiUrl;

  constructor(
    private fb: FormBuilder,
    private http: HttpClient,
    private authService: AuthService,
    private cdr: ChangeDetectorRef,
    private router: Router,
    private route: ActivatedRoute
  ) {
    this.uploadForm = this.fb.group({
      sessionName: ['', [Validators.required, Validators.minLength(3)]],
      rawDataText: [''] // Not required - either file or text is needed
    });
  }

  private modeSubscription?: Subscription;

  ngOnInit() {
    this.loadSessions();
    this.checkCrawlerSessionParam();
    // ?mode=upload membuka formulir unggah, dipakai panduan demo.
    this.modeSubscription = this.route.queryParamMap.subscribe((params) => {
      const mode = params.get('mode');
      if (!mode) return;
      this.backToModeSelection();
      if (mode === 'upload') this.selectUploadFile();
      this.router.navigate([], { replaceUrl: true });
    });

    // Start auto-refresh for sessions list
    this.startAutoRefresh();
    
    // All processing now happens on backend - no need to resume frontend processes
    console.log('✅ Component initialized - all processing handled by backend');
  }

  // ========== Crawler Session Redirect ==========

  private checkCrawlerSessionParam() {
    const sessionId = this.route.snapshot.queryParamMap.get('sessionId');
    if (!sessionId) return;

    // Remove query param from URL without reloading
    this.router.navigate([], { replaceUrl: true });

    // Wait for sessions to load then select the target session
    const trySelect = (attempts: number) => {
      const session = this.sessions.find(s => s.session_id === sessionId);
      if (session) {
        this.analysisMode = 'upload-file';
        this.selectSession(session);
        this.setSuccess('Data dari crawler berhasil dimuat. Pilih metode analisis untuk melanjutkan.');
      } else if (attempts > 0) {
        setTimeout(() => trySelect(attempts - 1), 500);
      } else {
        this.setError('Gagal memuat sesi dari crawler. Silakan refresh halaman atau coba lagi.');
      }
    };
    setTimeout(() => trySelect(10), 300);
  }

  // ========== Mode Selection ==========
  
  selectCrawler() {
    this.router.navigate(['/crawler']);
  }

  selectUploadFile() {
    this.analysisMode = 'upload-file';
    this.currentStep = 'upload';
  }

  backToModeSelection() {
    this.analysisMode = 'choose';
    this.resetState();
  }

  // ========== File Upload ==========

  useSampleData() {
    this.selectedFile = null;
    this.http.get('contoh-tweet.txt', { responseType: 'text' }).subscribe({
      next: (text) => this.uploadForm.patchValue({ sessionName: 'Data Contoh', rawDataText: text }),
      error: () => this.setError('Data contoh gagal dimuat. Coba lagi.')
    });
  }

  onFileSelected(event: any) {
    const file = event.target.files[0];
    console.log('📁 File selected:', file?.name, file?.type, file?.size);
    
    if (file) {
      // Check file size (50MB limit)
      const maxSizeBytes = 50 * 1024 * 1024; // 50MB
      if (file.size > maxSizeBytes) {
        this.setError('File too large. Maximum size is 50MB. Please reduce your dataset size.');
        return;
      }
      
      const isExcel = file.name.endsWith('.xlsx') || file.name.endsWith('.xls') ||
        file.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
        file.type === 'application/vnd.ms-excel';
      const isCsv = file.type === 'text/csv' || file.name.endsWith('.csv') || file.type === 'application/csv';
      const isTxt = file.type === 'text/plain' || file.name.endsWith('.txt') ||
        file.name.endsWith('.tsv') || file.type === 'text/tab-separated-values';

      if (isExcel || isCsv || isTxt) {
        this.selectedFile = file;
        console.log('✅ File stored in this.selectedFile:', file.name);

        if (file.size > 5 * 1024 * 1024) {
          console.log(`⚠️ Large file detected: ${(file.size / (1024 * 1024)).toFixed(1)}MB`);
        }

        if (isTxt) {
          this.readFileContent(file);
        }
        // CSV dan Excel dikirim langsung ke backend
      } else {
        this.setError('Please select a .txt, .csv, .tsv, or .xlsx file containing raw data');
      }
    }
  }

  private readFileContent(file: File) {
    const reader = new FileReader();
    reader.onload = (e: any) => {
      let content = e.target.result;
      
      // Handle CSV/TSV files by converting to expected format
      if (file.name.endsWith('.csv') || file.type === 'text/csv' || file.type === 'application/csv' ||
          file.name.endsWith('.tsv') || file.type === 'text/tab-separated-values') {
        content = this.convertCsvToRawFormat(content);
      }
      
      this.uploadForm.patchValue({ rawDataText: content });
    };
    reader.readAsText(file);
  }

  private convertCsvToRawFormat(csvContent: string): string {
    const lines = csvContent.trim().split('\n');
    const convertedLines: string[] = [];
    
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      
      // Skip header row if it looks like headers
      if (i === 0 && (line.toLowerCase().includes('timestamp') || 
                      line.toLowerCase().includes('username') || 
                      line.toLowerCase().includes('message') ||
                      line.toLowerCase().includes('date') || 
                      line.toLowerCase().includes('user') || 
                      line.toLowerCase().includes('tweet'))) {
        continue;
      }
      
      // Parse CSV/TSV line (handle both comma and tab separated)
      const fields = this.parseCsvLine(line);
      
      if (fields.length >= 3) {
        // Assume format: timestamp, username, message
        const timestamp = fields[0].trim();
        const username = fields[1].trim();
        const message = fields.slice(2).join(' ').trim(); // Join remaining fields as message
        
        // Convert to expected raw format: "timestamp username message 1"
        convertedLines.push(`${timestamp} ${username} ${message} 1`);
      } else if (fields.length === 1) {
        // Single field might be the raw format already
        convertedLines.push(fields[0]);
      }
    }
    
    return convertedLines.join('\n');
  }

  private parseCsvLine(line: string): string[] {
    // Auto-detect separator (tab or comma)
    const separator = line.includes('\t') ? '\t' : ',';
    
    // Simple split for tab-separated (most TSV files don't have quotes)
    if (separator === '\t') {
      return line.split('\t').map(field => field.trim());
    }
    
    // Advanced parsing for comma-separated with quotes
    const fields: string[] = [];
    let current = '';
    let inQuotes = false;
    
    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      
      if (char === '"') {
        if (inQuotes && line[i + 1] === '"') {
          // Escaped quote
          current += '"';
          i++; // Skip next quote
        } else {
          // Toggle quote state
          inQuotes = !inQuotes;
        }
      } else if (char === ',' && !inQuotes) {
        // Field separator
        fields.push(current.trim());
        current = '';
      } else {
        current += char;
      }
    }
    
    // Add the last field
    fields.push(current.trim());
    
    return fields;
  }

  // ========== Raw Data Upload ==========

  uploadRawData() {
    console.log('🔍 uploadRawData called');
    console.log('   Form valid:', !this.uploadForm.invalid);
    console.log('   Selected file:', this.selectedFile);
    console.log('   Form values:', this.uploadForm.value);
    
    // Check session name is provided
    const sessionName = this.uploadForm.get('sessionName')?.value;
    if (!sessionName || sessionName.trim().length < 3) {
      this.setError('Please provide a session name (minimum 3 characters)');
      return;
    }

    // Check if either file OR text is provided
    const rawDataText = this.uploadForm.get('rawDataText')?.value || '';
    if (!this.selectedFile && !rawDataText.trim()) {
      this.setError('Please provide raw data or upload a file');
      return;
    }

    this.loading.upload = true;
    this.clearMessages();

    // Check if CSV/TXT file is selected - upload directly to backend
    if (this.selectedFile) {
      console.log('📤 Uploading file to backend for processing');
      this.uploadFileToBackend();
      return;
    }

    // For pasted text data, also send to backend (no frontend processing)
    if (rawDataText.trim().length < 50) {
      this.setError('Raw data text must be at least 50 characters');
      this.loading.upload = false;
      return;
    }

    // Send pasted text to backend for processing
    this.uploadTextToBackend(rawDataText);
  }

  private uploadFileToBackend() {
    if (!this.selectedFile) {
      this.setError('No file selected');
      this.loading.upload = false;
      return;
    }

    const file = this.selectedFile;
    const isExcel = file.name.endsWith('.xlsx') || file.name.endsWith('.xls') ||
      file.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
      file.type === 'application/vnd.ms-excel';

    const formData = new FormData();
    const sessionName = this.uploadForm.value.sessionName || 'File Upload';

    if (isExcel) {
      formData.append('excelFile', file);
    } else {
      formData.append('csvFile', file);
    }
    formData.append('sessionName', sessionName);

    const headers = new HttpHeaders({
      'Authorization': `Bearer ${localStorage.getItem('token')}`
    });

    const endpoint = isExcel
      ? `${environment.apiUrl}/raw-data/upload-excel`
      : `${environment.apiUrl}/raw-data/upload-csv`;

    this.http.post<any>(endpoint, formData, { headers })
      .subscribe({
        next: (response) => {
          console.log('✅ File uploaded successfully:', response);
          this.setSuccess(`File berhasil diupload! Session: ${response.sessionId} (${response.totalItems} data)`);
          this.loading.upload = false;
          this.monitorUploadProgress(response.sessionId);
          this.loadSessions();
          this.uploadForm.reset();
          this.selectedFile = null;
        },
        error: (error) => {
          console.error('❌ File upload failed:', error);
          this.setError(error.error?.error || 'Gagal mengupload file');
          this.loading.upload = false;
        }
      });
  }

  private uploadTextToBackend(rawDataText: string) {
    // Parse text into array
    let rawDataArray: any[] = [];
    
    try {
      const trimmedText = rawDataText.trim();
      if (trimmedText.startsWith('[') || trimmedText.startsWith('{')) {
        const jsonData = JSON.parse(trimmedText);
        if (Array.isArray(jsonData)) {
          rawDataArray = jsonData;
        } else if (jsonData.data && Array.isArray(jsonData.data)) {
          rawDataArray = jsonData.data;
        } else {
          rawDataArray = [jsonData];
        }
      } else {
        rawDataArray = trimmedText.split('\n')
          .map((line: string) => line.trim())
          .filter((line: string) => line.length > 0);
      }
    } catch (jsonError) {
      rawDataArray = rawDataText.split('\n')
        .map((line: string) => line.trim())
        .filter((line: string) => line.length > 0);
    }

    if (rawDataArray.length < 20) {
      this.setError('Butuh minimal 20 baris data untuk dianalisis.');
      this.loading.upload = false;
      return;
    }

    // Send to backend API
    const headers = new HttpHeaders({
      'Authorization': `Bearer ${localStorage.getItem('token')}`,
      'Content-Type': 'application/json'
    });

    const body = {
      rawDataArray: rawDataArray,
      sessionName: this.uploadForm.value.sessionName || 'Text Upload'
    };

    this.http.post<any>(`${environment.apiUrl}/raw-data/upload`, body, { headers })
      .subscribe({
        next: (response) => {
          console.log('✅ Data uploaded successfully:', response);
          this.setSuccess('Data berhasil diunggah dan sedang diproses. Pilih sesinya untuk melanjutkan.');
          this.loading.upload = false;
          
          // Refresh sessions list
          this.loadSessions();
          
          // Reset form
          this.uploadForm.reset();
        },
        error: (error) => {
          console.error('❌ Upload failed:', error);
          this.setError(error.error?.error || 'Failed to upload data');
          this.loading.upload = false;
        }
      });
  }

  private monitorUploadProgress(sessionId: string) {
    const checkProgress = () => {
      const headers = new HttpHeaders({
        'Authorization': `Bearer ${localStorage.getItem('token')}`
      });

      this.http.get<any>(`${environment.apiUrl}/raw-data/progress/${sessionId}`, { headers })
        .subscribe({
          next: (response) => {
            console.log('📊 Upload progress:', response);
            
            if (response.status === 'uploaded' || response.status === 'completed') {
              console.log('✅ Upload completed');
              this.loadSessions();
            } else if (response.status === 'failed') {
              console.error('❌ Upload failed');
              this.loadSessions();
            } else {
              // Still processing, check again in 2 seconds
              setTimeout(checkProgress, 2000);
            }
          },
          error: (error) => {
            console.error('Error checking progress:', error);
          }
        });
    };

    // Start checking progress after 1 second
    setTimeout(checkProgress, 1000);
  }

  cancelUpload() {
    this.loading.upload = false;
    this.uploadForm.reset();
    this.selectedFile = null;
    this.clearMessages();
    this.setSuccess('Upload dibatalkan');
  }

  // ========== Session Management ==========

  loadSessions() {
    // Don't load sessions if not authenticated
    const token = localStorage.getItem('token');
    if (!token || token === 'null') {
      return;
    }
    
    this.loading.sessions = true;
    this.http.get(`${this.apiUrl}/raw-data/sessions`, { headers: this.getHeaders() })
      .subscribe({
        next: (response: any) => {
          this.sessions = (response.sessions || []).map((session: RawDataSession) => {
            // Restore library info from localStorage
            const libraryInfoStr = localStorage.getItem(`session_library_${session.session_id}`);
            if (libraryInfoStr) {
              const libraryInfo = JSON.parse(libraryInfoStr);
              session.library_id = libraryInfo.library_id;
              session.library_name = libraryInfo.library_name;
            }
            return session;
          });
          this.loading.sessions = false;
        },
        error: (error) => {
          this.setError('Failed to load sessions');
          this.loading.sessions = false;
        }
      });
  }

  selectSession(session: RawDataSession) {
    this.currentSession = session;

    // Completed sessions → load metrics from history and show results directly
    if (session.status === 'completed') {
      this.loadCompletedSessionResults(session);
      return;
    }

    // Check if there's an ongoing analysis for this session
    this.checkForOngoingAnalysis(session);

    // If no ongoing analysis was found, show method selection
    if (this.currentStep !== 'analyzing') {
      this.currentStep = 'method-selection';
    }
  }

  /** Go straight to method-selection so user can re-run with new parameters */
  reanalyzeSession(session: RawDataSession) {
    this.currentSession = session;
    this.officialTestMetrics     = null;
    this.officialBaselineMetrics = null;
    this.officialTrainingMetrics = null;
    this.analysisResults         = null;
    this.analysisIsInsetMode     = session.analysis_type === 'inset';
    this.analysisMethod          = session.analysis_type === 'inset' ? 'inset' : null;
    this.neutralMin              = -0.5;
    this.neutralMax              =  0.5;
    this.testSplit               = 0.2;
    this.currentStep             = 'method-selection';
  }

  private loadCompletedSessionResults(session: RawDataSession) {
    this.http.get<any>(`${this.apiUrl}/analysis-history?limit=50`, { headers: this.getHeaders() })
      .subscribe({
        next: (response) => {
          const analyses = response.analyses || [];
          const analysis = analyses.find((a: any) => a.session_id === session.session_id);

          if (analysis) {
            let parsedResults: any = {};
            try {
              const raw = analysis.sentiment_distribution;
              parsedResults = typeof raw === 'string' ? JSON.parse(raw) : (raw || {});
            } catch (_) { parsedResults = {}; }

            const isInset = session.analysis_type === 'inset' || !!parsedResults.isInsetMode;
            this.analysisMethod       = isInset ? 'inset' : 'library';
            this.analysisIsInsetMode  = isInset;
            this.officialTestMetrics     = parsedResults.testMetrics         || null;
            this.officialBaselineMetrics = parsedResults.baselineTestMetrics || null;
            this.officialTrainingMetrics = parsedResults.trainingMetrics     || null;

            // Restore analysis parameters for display in results step
            this.usedTestSplit  = parsedResults.testSplit  ?? 0.2;
            this.usedNeutralMin = parsedResults.neutralMin ?? (isInset ? -0.5 : null);
            this.usedNeutralMax = parsedResults.neutralMax ?? (isInset ?  0.5 : null);

            const sc = parsedResults.sentimentCounts || {};
            this.analysisProgress = {
              ...this.analysisProgress,
              isActive:    false,
              status:      'completed',
              totalItems:  session.total_items || 0,
              sentimentCounts: {
                positive: sc.positive ?? sc.Positive ?? 0,
                negative: sc.negative ?? sc.Negative ?? 0,
                neutral:  sc.neutral  ?? sc.Neutral  ?? 0
              }
            };
            this.analysisResults = parsedResults;
            this.currentStep     = 'results';
          } else {
            // No history entry found — for InSet let them re-adjust, else go to method selection
            if (session.analysis_type === 'inset') {
              this.analysisMethod = 'inset';
              this.currentStep    = 'inset';
              this.insetStatus    = 'loading';
              this.loadInsetDistribution();
            } else {
              this.currentStep = 'method-selection';
            }
          }
        },
        error: () => {
          this.setError('Gagal memuat hasil analisis. Silakan coba lagi.');
          this.currentStep = 'method-selection';
        }
      });
  }

  deleteSession(session: RawDataSession) {
    if (confirm(`Are you sure you want to delete session "${session.session_id}"?`)) {
      this.http.delete(`${this.apiUrl}/raw-data/session/${session.session_id}`, { headers: this.getHeaders() })
        .subscribe({
          next: () => {
            this.setSuccess('Session deleted successfully');
            this.loadSessions();
            if (this.currentSession?.session_id === session.session_id) {
              this.currentSession = null;
              this.currentStep = 'upload';
            }
          },
          error: (error) => {
            this.setError('Failed to delete session');
          }
        });
    }
  }

  // ========== Manual Labeling ==========

  loadLabelingData() {
    if (!this.currentSession) return;

    // Check if this session already has InSet scores (resuming a session)
    this.loadInsetDistribution();

    this.loading.labeling = true;
    this.http.get(`${this.apiUrl}/raw-data/labeling/${this.currentSession.session_id}`, { headers: this.getHeaders() })
      .subscribe({
        next: (response: any) => {
          this.labelingData = response.unlabeledData || [];
          if (response.minPerClass) this.minPerClass = response.minPerClass;
          // needsLabeling now comes with lowercase keys from backend
          this.labelingProgress = {
            positive: response.currentLabels.Positive,
            negative: response.currentLabels.Negative,
            neutral: response.currentLabels.Neutral,
            needed: response.needsLabeling  // { positive, negative, neutral }
          };
          this.loading.labeling = false;
        },
        error: (error) => {
          this.setError('Failed to load labeling data');
          this.loading.labeling = false;
        }
      });
  }

  skipItem(item: LabelingData) {
    this.labelingData = this.labelingData.filter(d => d.id !== item.id);
  }

  reloadLabelingData() {
    this.loadLabelingData();
  }

  labelItem(item: LabelingData, sentiment: 'Positive' | 'Negative' | 'Neutral') {
    if (!this.currentSession) return;

    const labels = [{ id: item.id, sentiment_label: sentiment }];

    this.http.post(`${this.apiUrl}/raw-data/labeling/${this.currentSession.session_id}`, 
      { labels }, { headers: this.getHeaders() })
      .subscribe({
        next: (response: any) => {
          this.setSuccess(`Labeled as ${sentiment}`);
          if (response.minPerClass) this.minPerClass = response.minPerClass;
          this.labelingProgress = {
            positive: response.currentLabels.Positive,
            negative: response.currentLabels.Negative,
            neutral: response.currentLabels.Neutral,
            needed: response.needsLabeling || {
              positive: Math.max(0, this.minPerClass - response.currentLabels.Positive),
              negative: Math.max(0, this.minPerClass - response.currentLabels.Negative),
              neutral:  Math.max(0, this.minPerClass - response.currentLabels.Neutral)
            }
          };
          
          // Remove labeled item from list
          this.labelingData = this.labelingData.filter(d => d.id !== item.id);
          
          // Check if labeling is complete
          if (response.isComplete) {
            this.setSuccess('Labeling complete! You can now import the labeled data to your training library.');
            // Note: User will click "Import Labeled Data" button to trigger import
          }
        },
        error: (error) => {
          this.setError('Failed to label item');
        }
      });
  }

  resetLabeling() {
    if (!this.currentSession) return;
    
    if (!confirm('Are you sure you want to reset all labels? This will clear all your progress.')) {
      return;
    }

    this.resettingLabels = true;
    this.http.post(`${this.apiUrl}/raw-data/labeling/${this.currentSession.session_id}/reset`, 
      {}, { headers: this.getHeaders() })
      .subscribe({
        next: (response: any) => {
          this.setSuccess(`${response.labelsCleared} labels cleared. Reloading data...`);
          
          // Reset progress — keep minPerClass as-is (will refresh from backend on reload)
          this.labelingProgress = {
            positive: 0,
            negative: 0,
            neutral: 0,
            needed: {
              positive: this.minPerClass,
              negative: this.minPerClass,
              neutral:  this.minPerClass
            }
          };
          
          // Reload labeling data
          this.loadLabelingData();
          this.resettingLabels = false;
        },
        error: (error) => {
          this.setError('Failed to reset labels');
          this.resettingLabels = false;
        }
      });
  }

  // ========== Removed: Analysis and Results sections ==========
  // The flow now goes directly from labeling to library selection

  // ========== Utility Methods ==========

  private getHeaders(): HttpHeaders {
    const token = this.authService.getToken();
    return new HttpHeaders().set('Authorization', `Bearer ${token}`);
  }

  private setError(message: string) {
    this.error = message;
    this.success = '';
    setTimeout(() => this.error = '', 5000);
  }

  private setSuccess(message: string) {
    this.success = message;
    this.error = '';
    setTimeout(() => this.success = '', 5000);
  }

  private clearMessages() {
    this.error = '';
    this.success = '';
  }

  private resetState() {
    this.currentSession = null;
    this.labelingData = [];
    this.selectedFile = null;
    this.uploadForm.reset();
    this.currentStep = 'upload';
    this.analysisMethod = null;
    this.clearMessages();
  }

  // ========== Helper Methods ==========

  get totalLabelingNeeded(): number {
    return (this.labelingProgress.needed.positive || 0) +
           (this.labelingProgress.needed.negative || 0) +
           (this.labelingProgress.needed.neutral  || 0);
  }

  get totalLabelingTarget(): number {
    return this.minPerClass * 3;
  }

  get totalLabeled(): number {
    return (this.labelingProgress.positive || 0) +
           (this.labelingProgress.negative || 0) +
           (this.labelingProgress.neutral  || 0);
  }

  get labelingProgressPercent(): number {
    const target = this.totalLabelingTarget;
    return target > 0 ? Math.round((this.totalLabeled / target) * 100) : 0;
  }

  formatDate(dateString: string): string {
    return new Date(dateString).toLocaleString();
  }

  // Auto-refresh sessions list every 5 seconds
  private startAutoRefresh() {
    this.refreshInterval = setInterval(() => {
      // Only refresh if authenticated
      const token = localStorage.getItem('token');
      if (token && token !== 'null') {
        this.loadSessions();
      }
    }, 5000);
  }

  // ========== Word Library Selection ==========
  
  loadWordLibraries() {
    this.http.get<any>(`${this.apiUrl}/word-libraries`, { headers: this.getHeaders() })
      .subscribe({
        next: (response) => {
          this.wordLibraries = response.libraries || [];
          // If user has no libraries, auto-select 'new' mode
          if (this.wordLibraries.length === 0) {
            this.librarySelectionMode = 'new';
          } else {
            this.librarySelectionMode = 'existing';
            // Pre-select first library
            if (this.wordLibraries.length > 0) {
              this.selectedLibraryId = this.wordLibraries[0].id;
            }
          }
        },
        error: (error) => {
          console.error('Error loading word libraries:', error);
          this.setError('Failed to load word libraries');
        }
      });
  }

  getSelectedLibraryName(): string {
    if (!this.selectedLibraryId) return '';
    const library = this.wordLibraries.find(lib => lib.id === this.selectedLibraryId);
    return library ? library.name : '';
  }

  proceedToLabeling() {
    // Validate library selection first
    if (this.librarySelectionMode === 'new' && !this.newLibraryName.trim()) {
      this.setError('Please enter a library name');
      return;
    }
    
    if (this.librarySelectionMode === 'existing' && !this.selectedLibraryId) {
      this.setError('Please select a library');
      return;
    }
    
    // Store library selection for this session
    if (this.currentSession) {
      const libraryInfo = {
        library_id: this.librarySelectionMode === 'existing' ? this.selectedLibraryId : null,
        library_name: this.librarySelectionMode === 'existing' ? this.getSelectedLibraryName() : this.newLibraryName
      };
      localStorage.setItem(`session_library_${this.currentSession.session_id}`, JSON.stringify(libraryInfo));
      
      // Update current session with library info
      this.currentSession.library_id = libraryInfo.library_id || undefined;
      this.currentSession.library_name = libraryInfo.library_name;
    }
    
    // Proceed to labeling step
    this.currentStep = 'labeling';
    this.loadLabelingData();
  }

  proceedWithLabeledImport() {
    // This is called after labeling is complete
    if (this.librarySelectionMode === 'new') {
      this.importingToLibrary = true;
      
      this.http.post<any>(`${this.apiUrl}/word-libraries`, {
        name: this.newLibraryName,
        description: this.newLibraryDescription || ''
      }, { headers: this.getHeaders() })
        .subscribe({
          next: (response) => {
            const libraryId = response.libraryId;
            this.importLabeledTweetsToLibrary(libraryId);
          },
          error: (error) => {
            console.error('Error creating library:', error);
            this.setError('Failed to create word library');
            this.importingToLibrary = false;
          }
        });
    } else {
      this.importingToLibrary = true;
      this.importLabeledTweetsToLibrary(this.selectedLibraryId!);
    }
  }

  importLabeledTweetsToLibrary(libraryId: number) {
    if (!this.currentSession) {
      this.setError('No active session');
      this.importingToLibrary = false;
      return;
    }
    
    this.http.post<any>(
      `${this.apiUrl}/word-libraries/${libraryId}/import-labeled-tweets`,
      { sessionId: this.currentSession.session_id },
      { headers: this.getHeaders() }
    ).subscribe({
      next: (response) => {
        this.importingToLibrary = false;
        this.setSuccess(`Successfully imported ${response.samplesAdded} samples and extracted ${response.wordsAdded} unique words!`);
        
        // Redirect to Training Data page after 2 seconds
        setTimeout(() => {
          window.location.href = '/train-data';
        }, 2000);
      },
      error: (error) => {
        console.error('Error importing labeled tweets:', error);
        this.setError('Failed to import labeled tweets to library');
        this.importingToLibrary = false;
      }
    });
  }

  runSentimentAnalysis() {
    if (!this.selectedLibraryId || !this.currentSession) {
      this.setError('Please select a library first');
      return;
    }

    this.clearMessages();
    this.currentStep = 'analyzing';
    
    // Initialize analysis progress
    this.analysisProgress = {
      isActive: true,
      progressKey: '',
      status: 'processing',
      totalItems: 0,
      processedItems: 0,
      currentBatch: 0,
      totalBatches: 0,
      libraryName: this.getSelectedLibraryName(),
      sentimentCounts: { positive: 0, negative: 0, neutral: 0 },
      startTime: new Date(),
      completedAt: null,
      error: ''
    };

    this.http.post<any>(`${this.apiUrl}/raw-data/analyze-with-library`, {
      sessionId: this.currentSession.session_id,
      libraryId: this.selectedLibraryId,
      testSplit: this.testSplit
    }, { headers: this.getHeaders() })
      .subscribe({
        next: (response) => {
          // Analysis started, begin polling for progress
          this.analysisProgress.progressKey = response.progressKey;
          this.analysisProgress.totalItems = response.totalItems;
          
          // Start polling for progress
          this.startProgressPolling();
        },
        error: (error) => {
          console.error('Error starting sentiment analysis:', error);
          console.error('Error details:', error.error);
          const errorMsg = error.error?.error || error.error?.hint || 'Failed to start sentiment analysis';
          this.setError(errorMsg);
          this.currentStep = 'library-selection';
          this.analysisProgress.isActive = false;
        }
      });
  }

  startProgressPolling() {
    // Poll every 1 second
    this.progressInterval = setInterval(() => {
      this.checkAnalysisProgress();
    }, 1000);
  }

  checkAnalysisProgress() {
    if (!this.analysisProgress.progressKey) return;

    this.http.get<any>(`${this.apiUrl}/raw-data/library-progress/${this.analysisProgress.progressKey}`, {
      headers: this.getHeaders()
    }).subscribe({
      next: (progress) => {
        this.analysisProgress.status = progress.status;
        this.analysisProgress.processedItems = progress.processedItems || 0;
        this.analysisProgress.currentBatch = progress.currentBatch || 0;
        this.analysisProgress.totalBatches = progress.totalBatches || 0;
        
        if (progress.status === 'completed' || progress.status === 'cancelled') {
          // Analysis completed or cancelled
          this.analysisProgress.isActive = false;
          this.analysisProgress.completedAt = new Date(progress.completedAt || progress.cancelledAt);
          this.analysisProgress.sentimentCounts = progress.sentimentCounts || { Positive: 0, Negative: 0, Neutral: 0 };
          this.analysisResults = progress;
          
          // Stop polling
          if (this.progressInterval) {
            clearInterval(this.progressInterval);
            this.progressInterval = null;
          }
          
          // Move to results step
          if (progress.status === 'completed') {
            this.currentStep = 'results';
            this.setSuccess(`Successfully analyzed ${this.analysisProgress.totalItems} tweets!`);
          } else if (progress.status === 'cancelled') {
            this.currentStep = 'results';
            this.setSuccess(`Analysis cancelled. Processed ${this.analysisProgress.processedItems} of ${this.analysisProgress.totalItems} tweets.`);
          }
          
          // Store library info
          const libraryInfo = {
            library_id: this.selectedLibraryId,
            library_name: this.getSelectedLibraryName()
          };
          localStorage.setItem(`session_library_${this.currentSession!.session_id}`, JSON.stringify(libraryInfo));
          
        } else if (progress.status === 'error') {
          // Analysis failed
          this.analysisProgress.isActive = false;
          this.analysisProgress.error = progress.error || 'Unknown error';
          
          // Stop polling
          if (this.progressInterval) {
            clearInterval(this.progressInterval);
            this.progressInterval = null;
          }
          
          this.setError(`Analysis failed: ${progress.error}`);
          this.currentStep = 'library-selection';
        }
      },
      error: (error) => {
        console.error('Error checking progress:', error);
        // Don't stop polling on network errors, continue trying
      }
    });
  }

  getAnalysisPercentage(): number {
    if (this.analysisProgress.totalItems === 0) return 0;
    return Math.round((this.analysisProgress.processedItems / this.analysisProgress.totalItems) * 100);
  }

  cancelAnalysis() {
    if (!this.analysisProgress.progressKey) return;

    if (!confirm('Are you sure you want to cancel the analysis? Progress will be lost.')) {
      return;
    }

    this.http.post<any>(
      `${this.apiUrl}/raw-data/cancel-library-analysis/${this.analysisProgress.progressKey}`,
      {},
      { headers: this.getHeaders() }
    ).subscribe({
      next: (response) => {
        console.log('Analysis cancelled:', response);
        this.setSuccess('Analysis cancelled successfully');
        
        // Stop polling
        if (this.progressInterval) {
          clearInterval(this.progressInterval);
          this.progressInterval = null;
        }
        
        // Update status
        this.analysisProgress.status = 'cancelled';
        this.analysisProgress.isActive = false;
      },
      error: (error) => {
        console.error('Error cancelling analysis:', error);
        this.setError(error.error?.error || 'Failed to cancel analysis');
      }
    });
  }

  viewAnalysisHistory() {
    this.router.navigate(['/analysis-history']);
  }

  startNewAnalysis() {
    // Reset to upload step
    this.currentStep = 'upload';
    this.analysisProgress.isActive = false;
    this.analysisResults = null;
    this.currentSession = null;
    this.selectedLibraryId = null;
    this.clearMessages();
    this.loadSessions();
  }

  skipLibraryImport() {
    // User wants to skip importing to library
    this.router.navigate(['/train-data']);
  }

  // ========== Method Selection ==========

  onDataCleaned(remaining: number) {
    if (this.currentSession) this.currentSession.total_items = remaining;
    this.loadSessions();
  }

  selectMethod(method: 'inset' | 'library' | 'manual') {
    this.analysisMethod = method;
    switch (method) {
      case 'inset':
        this.currentStep = 'inset';
        this.insetStatus = 'loading';
        this.loadInsetDistribution();
        break;
      case 'library':
        this.currentStep = 'library-selection';
        this.loadWordLibraries();
        break;
      case 'manual':
        this.currentStep = 'library-selection';
        this.loadWordLibraries();
        break;
    }
  }

  backToMethodSelection() {
    this.currentStep = 'method-selection';
    this.analysisMethod = null;
  }

  get progressSteps(): Array<{ label: string; key: string }> {
    switch (this.analysisMethod) {
      case 'inset':
        return [
          { label: 'Upload',   key: 'upload' },
          { label: 'Metode',   key: 'method-selection' },
          { label: 'InSet',    key: 'inset' },
          { label: 'Analisis', key: 'analyzing' },
          { label: 'Hasil',    key: 'results' }
        ];
      case 'library':
        return [
          { label: 'Upload',   key: 'upload' },
          { label: 'Metode',   key: 'method-selection' },
          { label: 'Library',  key: 'library-selection' },
          { label: 'Analisis', key: 'analyzing' },
          { label: 'Hasil',    key: 'results' }
        ];
      case 'manual':
        return [
          { label: 'Upload',   key: 'upload' },
          { label: 'Metode',   key: 'method-selection' },
          { label: 'Library',  key: 'library-selection' },
          { label: 'Labeling', key: 'labeling' }
        ];
      default:
        return [
          { label: 'Upload',   key: 'upload' },
          { label: 'Metode',   key: 'method-selection' },
          { label: 'Analisis', key: 'analyzing' },
          { label: 'Hasil',    key: 'results' }
        ];
    }
  }

  get currentStepIndex(): number {
    return this.progressSteps.findIndex(s => s.key === this.currentStep);
  }

  returnToSessionsWhileAnalyzing() {
    // Save analysis state to localStorage so we can restore it
    if (this.analysisProgress.progressKey) {
      const analysisState = {
        progressKey: this.analysisProgress.progressKey,
        sessionId: this.currentSession?.session_id,
        libraryId: this.selectedLibraryId,
        libraryName: this.analysisProgress.libraryName,
        totalItems: this.analysisProgress.totalItems,
        startedAt: this.analysisProgress.startTime
      };
      localStorage.setItem('ongoing_analysis', JSON.stringify(analysisState));
    }
    
    // Keep polling running in background
    // Don't clear progressInterval - let it continue
    
    // Go back to sessions view
    this.currentStep = 'upload';
    this.setSuccess('Analysis is running in the background. Click "Continue" on the session to check progress.');
  }

  checkForOngoingAnalysis(session: any) {
    if (session.status !== 'processing') return;
    console.log('📊 Session is processing, checking for ongoing analysis...');

    // ── InSet analysis: progress key is just sessionId ────────────────
    if (session.analysis_type === 'inset') {
      this.http.get<any>(`${this.apiUrl}/raw-data/analyze/${session.session_id}/progress`, {
        headers: this.getHeaders()
      }).subscribe({
        next: (progress) => {
          if (!progress || progress.status === 'idle') return;

          this.analysisMethod = 'inset';
          this.analysisProgress = {
            ...this.analysisProgress,
            isActive:       progress.status === 'processing',
            status:         progress.status,
            totalItems:     progress.totalItems     || session.total_items || 0,
            processedItems: progress.processedItems || 0,
            currentBatch:   progress.currentBatch   || 0,
            totalBatches:   progress.totalBatches   || 0,
            libraryName:    'InSet Lexicon (TF-IDF + Naive Bayes)',
            sentimentCounts: progress.sentimentCounts || { positive: 0, negative: 0, neutral: 0 },
            startTime:      new Date(progress.startedAt || Date.now()),
            completedAt:    progress.completedAt ? new Date(progress.completedAt) : null,
            error:          progress.error || ''
          };

          if (progress.status === 'processing') {
            this.currentStep = 'analyzing';
            this.pollInsetAnalysisProgress();
          } else if (progress.status === 'completed') {
            this.officialTestMetrics     = progress.testMetrics         || null;
            this.officialBaselineMetrics = progress.baselineTestMetrics || null;
            this.officialTrainingMetrics = progress.trainingMetrics     || null;
            this.analysisIsInsetMode     = true;
            this.currentStep = 'results';
          }
        },
        error: () => { /* no inset progress found, go to method selection */ }
      });
      return;
    }

    // ── Library analysis: progress key is sessionId_library ──────────
    // Check localStorage first
    const savedState = localStorage.getItem('ongoing_analysis');
    if (savedState) {
      try {
        const analysisState = JSON.parse(savedState);
        if (analysisState.sessionId === session.session_id) {
          this.currentSession = session;
          this.selectedLibraryId = analysisState.libraryId;
          this.analysisMethod = 'library';
          this.analysisProgress = {
            isActive: true,
            progressKey: analysisState.progressKey,
            status: 'processing',
            totalItems: analysisState.totalItems,
            processedItems: 0,
            currentBatch: 0,
            totalBatches: 0,
            libraryName: analysisState.libraryName,
            sentimentCounts: { positive: 0, negative: 0, neutral: 0 },
            startTime: new Date(analysisState.startedAt),
            completedAt: null,
            error: ''
          };
          this.currentStep = 'analyzing';
          this.startProgressPolling();
          return;
        }
      } catch (_) {}
    }

    // Fallback: query backend for library progress
    const progressKey = `${session.session_id}_library`;
    this.http.get<any>(`${this.apiUrl}/raw-data/library-progress/${progressKey}`, {
      headers: this.getHeaders()
    }).subscribe({
      next: (progress) => {
        if (progress && progress.status === 'processing') {
          this.currentSession = session;
          this.selectedLibraryId = progress.libraryId;
          this.analysisMethod = 'library';
          this.analysisProgress = {
            isActive: true,
            progressKey: progressKey,
            status: 'processing',
            totalItems: progress.totalItems,
            processedItems: progress.processedItems || 0,
            currentBatch: progress.currentBatch || 0,
            totalBatches: progress.totalBatches || 0,
            libraryName: progress.libraryName || 'Word Library',
            sentimentCounts: { positive: 0, negative: 0, neutral: 0 },
            startTime: new Date(progress.startedAt),
            completedAt: null,
            error: ''
          };
          this.currentStep = 'analyzing';
          this.startProgressPolling();
        }
      },
      error: () => {}
    });
  }

  // ========== Data Viewer ==========
  
  viewSessionData(session: RawDataSession) {
    console.log('👁️ Viewing data for session:', session.session_id);
    this.viewingDataSession = session;
    this.dataCurrentPage = 1;
    this.dataTotalPages = Math.ceil(session.total_items / this.dataPageSize);
    this.loadDataPage(1);
  }
  
  loadDataPage(page: number) {
    if (!this.viewingDataSession || page < 1 || page > this.dataTotalPages) {
      return;
    }
    
    this.dataCurrentPage = page;
    this.loadingData = true;
    const offset = (page - 1) * this.dataPageSize;
    
    this.http.get<any>(`${this.apiUrl}/raw-data/view/${this.viewingDataSession.session_id}?limit=${this.dataPageSize}&offset=${offset}`, {
      headers: this.getHeaders()
    }).subscribe({
      next: (response) => {
        this.viewingDataList = response.data || [];
        this.loadingData = false;
        console.log(`✅ Loaded ${this.viewingDataList.length} items for page ${page}`);
      },
      error: (error) => {
        console.error('❌ Error loading session data:', error);
        this.setError('Failed to load session data');
        this.loadingData = false;
      }
    });
  }
  
  closeDataViewer() {
    this.viewingDataSession = null;
    this.viewingDataList = [];
    this.dataCurrentPage = 1;
    this.dataTotalPages = 1;
    this.editingItemId = null;
    this.editingItemText = '';
  }
  
  // ========== CRUD Operations ==========
  
  startEditItem(item: any) {
    this.editingItemId = item.id;
    this.editingItemText = item.clean_text || item.raw_data;
  }
  
  cancelEditItem() {
    this.editingItemId = null;
    this.editingItemText = '';
  }
  
  saveEditItem(item: any) {
    if (!this.editingItemText.trim()) {
      this.setError('Text cannot be empty');
      return;
    }
    
    this.loadingData = true;
    
    this.http.put<any>(`${this.apiUrl}/raw-data/item/${item.id}`, {
      clean_text: this.editingItemText.trim()
    }, {
      headers: this.getHeaders()
    }).subscribe({
      next: (response) => {
        console.log('✅ Item updated successfully');
        this.setSuccess('Item updated successfully');
        
        // Update the item in the list
        const index = this.viewingDataList.findIndex(i => i.id === item.id);
        if (index !== -1) {
          this.viewingDataList[index].clean_text = this.editingItemText.trim();
        }
        
        this.editingItemId = null;
        this.editingItemText = '';
        this.loadingData = false;
      },
      error: (error) => {
        console.error('❌ Error updating item:', error);
        this.setError('Failed to update item');
        this.loadingData = false;
      }
    });
  }
  
  deleteItem(item: any) {
    if (!confirm(`Are you sure you want to delete this item?\n\n"${(item.clean_text || item.raw_data).substring(0, 100)}..."`)) {
      return;
    }
    
    this.loadingData = true;
    
    this.http.delete<any>(`${this.apiUrl}/raw-data/item/${item.id}`, {
      headers: this.getHeaders()
    }).subscribe({
      next: (response) => {
        console.log('✅ Item deleted successfully');
        this.setSuccess('Item deleted successfully');
        
        // Remove from list
        this.viewingDataList = this.viewingDataList.filter(i => i.id !== item.id);
        
        // Update session total
        if (this.viewingDataSession) {
          this.viewingDataSession.total_items--;
          this.dataTotalPages = Math.ceil(this.viewingDataSession.total_items / this.dataPageSize);
          
          // If current page is now empty and not the first page, go to previous page
          if (this.viewingDataList.length === 0 && this.dataCurrentPage > 1) {
            this.loadDataPage(this.dataCurrentPage - 1);
          } else {
            this.loadingData = false;
          }
        } else {
          this.loadingData = false;
        }
        
        // Refresh sessions list to update counts
        this.loadSessions();
      },
      error: (error) => {
        console.error('❌ Error deleting item:', error);
        this.setError('Failed to delete item');
        this.loadingData = false;
      }
    });
  }

  // ── InSet auto-labeling methods ───────────────────────────────────────────

  /** Run InSet scoring on all tweets in the current session. */
  autoLabelWithInset() {
    if (!this.currentSession) return;
    this.insetStatus = 'loading';
    this.error = '';

    this.http.post<any>(
      `${this.apiUrl}/raw-data/auto-label/${this.currentSession.session_id}`,
      { neutralMin: this.neutralMin, neutralMax: this.neutralMax },
      { headers: this.getHeaders() }
    ).subscribe({
      next: (res) => {
        this.insetStatus       = 'done';
        this.insetDistribution = res.distribution;
        this.insetCoverage     = res.coverage;
        this.insetTotal        = res.total;
        this.insetLexiconSize  = res.lexiconSize;
      },
      error: (err) => {
        this.insetStatus = 'error';
        this.error = err.error?.error || 'Auto-labeling gagal. Pastikan InSet sudah di-seed.';
      }
    });
  }

  /**
   * Re-classify using stored inset_score values and the current threshold
   * sliders — NO lexicon re-load on the server.
   */
  relabelWithThreshold() {
    if (!this.currentSession || this.insetStatus !== 'done') return;
    this.relabelLoading = true;
    this.error = '';

    this.http.post<any>(
      `${this.apiUrl}/raw-data/relabel/${this.currentSession.session_id}`,
      { neutralMin: this.neutralMin, neutralMax: this.neutralMax },
      { headers: this.getHeaders() }
    ).subscribe({
      next: (res) => {
        this.insetDistribution = res.distribution;
        this.relabelLoading    = false;
      },
      error: (err) => {
        this.error = err.error?.error || 'Relabel gagal.';
        this.relabelLoading = false;
      }
    });
  }

  /** Load distribution from server (for existing sessions that already have inset_score). */
  loadInsetDistribution() {
    if (!this.currentSession) return;

    this.http.get<any>(
      `${this.apiUrl}/raw-data/label-distribution/${this.currentSession.session_id}`,
      { headers: this.getHeaders() }
    ).subscribe({
      next: (res) => {
        if (res.labeled > 0) {
          this.insetStatus = 'done';
          this.insetTotal  = res.labeled; // use labeled count, not total
          const d = res.distribution as Record<string, { count: number }>;
          this.insetDistribution = {
            Positive: d['Positive']?.count || 0,
            Negative: d['Negative']?.count || 0,
            Neutral:  d['Neutral']?.count  || 0
          };
        } else {
          this.insetStatus = 'idle';
        }
      },
      error: () => { this.insetStatus = 'idle'; }
    });
  }

  /** Go back to threshold controls so user can re-label and re-run analysis. */
  backToThresholdAdjustment() {
    this.officialTestMetrics     = null;
    this.officialBaselineMetrics = null;
    this.officialTrainingMetrics = null;
    this.currentStep  = 'inset';
    this.analysisMethod = 'inset';
    this.insetStatus  = 'loading';
    this.loadInsetDistribution();
  }

  /** Kick off TF-IDF + NB analysis using InSet-labeled rows as training. */
  runInsetAnalysis() {
    if (!this.currentSession) return;
    this.currentStep = 'analyzing';
    this.error = '';

    this.analysisProgress = {
      ...this.analysisProgress,
      isActive:       true,
      status:         'processing',
      totalItems:     this.insetTotal,
      processedItems: 0,
      libraryName:    'InSet Lexicon (TF-IDF + Naive Bayes)',
      sentimentCounts: { positive: 0, negative: 0, neutral: 0 }
    };

    // Capture params used for this analysis run (shown in results)
    this.usedTestSplit   = this.testSplit;
    this.usedNeutralMin  = this.neutralMin;
    this.usedNeutralMax  = this.neutralMax;

    this.http.post<any>(
      `${this.apiUrl}/raw-data/analyze/${this.currentSession.session_id}`,
      { testSplit: this.testSplit, neutralMin: this.neutralMin, neutralMax: this.neutralMax },
      { headers: this.getHeaders() }
    ).subscribe({
      next: (res) => {
        // Poll progress after request accepted
        this.pollInsetAnalysisProgress();
      },
      error: (err) => {
        this.error = err.error?.error || 'Analisis gagal.';
        this.currentStep = 'inset';
      }
    });
  }

  private pollInsetAnalysisProgress() {
    if (!this.currentSession) return;
    const sessionId = this.currentSession.session_id;

    let failures = 0;
    const poll = this.progressInterval = setInterval(() => {
      this.http.get<any>(
        `${this.apiUrl}/raw-data/analyze/${sessionId}/progress`,
        { headers: this.getHeaders() }
      ).subscribe({
        next: (progress) => {
          failures = 0;
          if (progress.status === 'completed') {
            clearInterval(poll);
            this.analysisProgress.status        = 'completed';
            this.analysisProgress.sentimentCounts = progress.sentimentCounts || { positive: 0, negative: 0, neutral: 0 };
            // Capture official evaluation metrics
            this.officialTestMetrics     = progress.testMetrics         || null; // ComplementNB
            this.officialBaselineMetrics = progress.baselineTestMetrics || null; // MultinomialNB
            this.officialTrainingMetrics = progress.trainingMetrics     || null;
            this.analysisIsInsetMode     = progress.isInsetMode         || false;
            this.currentStep = 'results';
            this.cdr.detectChanges();
          } else if (progress.status === 'failed') {
            clearInterval(poll);
            this.error = progress.error || 'Analisis gagal.';
            this.currentStep = 'inset';
          } else {
            this.analysisProgress.processedItems = progress.processedItems || 0;
            this.analysisProgress.currentBatch   = progress.currentBatch   || 0;
            this.analysisProgress.totalBatches   = progress.totalBatches   || 0;
            this.cdr.detectChanges();
          }
        },
        error: () => {
          // Satu kegagalan jaringan tidak boleh menghentikan pemantauan diam-diam.
          if (++failures < 5) return;
          clearInterval(poll);
          this.error = 'Koneksi ke server terputus. Analisis tetap berjalan; buka Riwayat untuk melihat hasilnya.';
          this.cdr.detectChanges();
        }
      });
    }, 3000);
  }

  /** Helper: return percent string for a count relative to total */
  insetPct(count: number): string {
    if (!this.insetTotal || this.insetTotal === 0) return '0%';
    return ((count / this.insetTotal) * 100).toFixed(1) + '%';
  }

  /** Format a float metric for display */
  fmtPct(v: number | undefined): string {
    return v != null ? (v * 100).toFixed(2) + '%' : 'N/A';
  }

  ngOnDestroy() {
    this.modeSubscription?.unsubscribe();
    clearInterval(this.refreshInterval);
    // Clear polling interval when component is destroyed
    if (this.progressInterval) {
      clearInterval(this.progressInterval);
      this.progressInterval = null;
    }
  }
}
