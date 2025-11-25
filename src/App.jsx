import React, { useState, useRef, useEffect } from 'react';
import { Upload, Highlighter, Download, Trash2, FileText, Plus, ZoomIn, ZoomOut, Save, X, Edit3, Printer, FolderOpen, FileJson, Crop, Languages, Loader2, Copy } from 'lucide-react';
// 로컬 환경 필수: react-pdf 라이브러리
import { Document, Page, pdfjs } from 'react-pdf';
// 🤖 로컬 AI 번역 라이브러리
import { pipeline, env } from '@xenova/transformers';

// PDF 워커 설정
pdfjs.GlobalWorkerOptions.workerSrc = `//unpkg.com/pdfjs-dist@${pdfjs.version}/build/pdf.worker.min.mjs`;

// transformers.js 설정 (CDN에서 모델 로드 허용)
env.allowLocalModels = false;
env.useBrowserCache = true;

import 'react-pdf/dist/Page/TextLayer.css';
import 'react-pdf/dist/Page/AnnotationLayer.css';

// 🎨 색상 팔레트
const HIGHLIGHT_COLORS = [
  { id: 'yellow', bg: 'bg-yellow-300/50', border: 'border-yellow-500', label: '노랑', hex: '#fde047' },
  { id: 'green', bg: 'bg-green-300/50', border: 'border-green-500', label: '초록', hex: '#86efac' },
  { id: 'blue', bg: 'bg-blue-300/50', border: 'border-blue-500', label: '파랑', hex: '#93c5fd' },
  { id: 'pink', bg: 'bg-pink-300/50', border: 'border-pink-500', label: '분홍', hex: '#f9a8d4' },
  { id: 'purple', bg: 'bg-purple-300/50', border: 'border-purple-500', label: '보라', hex: '#d8b4fe' },
];

export default function App() {
  // 상태 관리
  const [annotations, setAnnotations] = useState([]);
  const [pdfFile, setPdfFile] = useState(null);
  const [fileName, setFileName] = useState(null);
  
  // PDF 뷰어 상태
  const [numPages, setNumPages] = useState(null);
  const [scale, setScale] = useState(1.2); 

  // 모드 관리 (텍스트 선택 vs 영역 선택)
  const [isAreaSelectionMode, setIsAreaSelectionMode] = useState(false);

  // 하이라이팅 팝업 상태
  const [selectionPopup, setSelectionPopup] = useState(null); 
  const [noteInput, setNoteInput] = useState('');
  const [selectedColor, setSelectedColor] = useState(HIGHLIGHT_COLORS[0]);

  // 🤖 번역 관련 상태
  const [translation, setTranslation] = useState('');
  const [isTranslating, setIsTranslating] = useState(false);
  const translatorRef = useRef(null); // 번역 모델 인스턴스 저장

  // 영역 드래그 상태
  const [dragStart, setDragStart] = useState(null); 
  const [currentDragRect, setCurrentDragRect] = useState(null); 

  // 활성화 및 수정 상태
  const [activeAnnotationId, setActiveAnnotationId] = useState(null);
  const [editingId, setEditingId] = useState(null); 
  const [editContent, setEditContent] = useState('');
  
  // UI 상태
  const [showReport, setShowReport] = useState(false);
  
  const sidebarRefs = useRef({});
  const jsonInputRef = useRef(null);

  // 1. PDF 파일 업로드
  const handleFileUpload = (e) => {
    const file = e.target.files[0];
    if (file) {
      setFileName(file.name);
      setPdfFile(file);
      setNumPages(null);
      setAnnotations([]); 
      setSelectionPopup(null);
      setActiveAnnotationId(null);
      setShowReport(false);
      setIsAreaSelectionMode(false);
    }
  };

  // 2-1. 텍스트 드래그 감지 (스마트 병합 로직 포함)
  const handleTextSelection = () => {
    if (isAreaSelectionMode) return; 

    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
      if (!noteInput && !selectionPopup) {
        setSelectionPopup(null);
        setTranslation(''); // 팝업 닫힐 때 번역 초기화
      }
      return;
    }

    const text = selection.toString().trim();
    if (!text) return;

    try {
      const range = selection.getRangeAt(0);
      let container = range.commonAncestorContainer;
      if (container.nodeType === 3) container = container.parentNode; 
      
      const pageElement = container.closest('.pdf-page-container');
      
      if (!pageElement) {
        setSelectionPopup(null);
        return;
      }

      const pageNumber = parseInt(pageElement.dataset.pageNumber, 10);
      const pageRect = pageElement.getBoundingClientRect();
      const clientRects = Array.from(range.getClientRects());

      const rawRects = clientRects.map(r => ({
         left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height
      }));

      const mergedRects = [];
      // 오차 범위를 넓혀서 이탤릭체나 폰트 크기가 미세하게 달라도 한 줄로 인식하게 함
      const V_TOLERANCE = 20; 
      const H_TOLERANCE = 20; 

      rawRects.forEach(rect => {
        if (mergedRects.length === 0) {
          mergedRects.push(rect);
          return;
        }
        const last = mergedRects[mergedRects.length - 1];
        const lastMidY = last.top + (last.height / 2);
        const rectMidY = rect.top + (rect.height / 2);
        
        // 같은 줄인지 판단 (중심점 Y좌표 비교)
        const isSameLine = Math.abs(rectMidY - lastMidY) < V_TOLERANCE;
        // 바로 옆인지 판단
        const isAdjacent = (rect.left - last.right) < H_TOLERANCE; 

        if (isSameLine && isAdjacent) {
          // 병합
          const newRight = Math.max(last.right, rect.right);
          last.width = newRight - last.left;
          last.right = newRight;
          // 높이 보정
          const newTop = Math.min(last.top, rect.top);
          const newBottom = Math.max(last.bottom, rect.bottom);
          last.top = newTop;
          last.height = newBottom - newTop;
          last.bottom = newBottom;
        } else {
          mergedRects.push(rect);
        }
      });

      const relativeRects = mergedRects.map(rect => ({
        left: ((rect.left - pageRect.left) / pageRect.width) * 100,
        top: ((rect.top - pageRect.top) / pageRect.height) * 100,
        width: (rect.width / pageRect.width) * 100,
        height: (rect.height / pageRect.height) * 100
      }));

      const firstRect = clientRects[0]; 
      
      setSelectionPopup({
        x: firstRect.left + (firstRect.width / 2),
        y: firstRect.top - 10,
        text: text,
        type: 'text',
        rects: relativeRects,
        pageNumber: pageNumber
      });
      
      setTranslation(''); // 새 선택 시 기존 번역 초기화
      setSelectedColor(HIGHLIGHT_COLORS[0]);

    } catch (err) {
      console.error("Selection parsing error:", err);
      setSelectionPopup(null);
    }
  };

  // 2-2. 영역 선택 핸들러 (이미지/그림)
  const handleAreaMouseDown = (e, pageNumber) => {
    if (!isAreaSelectionMode) return;
    e.preventDefault(); 

    const pageElement = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - pageElement.left;
    const y = e.clientY - pageElement.top;

    setDragStart({ x, y, pageNumber, pageLeft: pageElement.left, pageTop: pageElement.top, pageWidth: pageElement.width, pageHeight: pageElement.height });
    setCurrentDragRect({ left: x, top: y, width: 0, height: 0 });
    setSelectionPopup(null);
    setTranslation('');
  };

  const handleAreaMouseMove = (e) => {
    if (!isAreaSelectionMode || !dragStart) return;

    const currentX = e.clientX - dragStart.pageLeft;
    const currentY = e.clientY - dragStart.pageTop;

    const width = Math.abs(currentX - dragStart.x);
    const height = Math.abs(currentY - dragStart.y);
    const left = Math.min(currentX, dragStart.x);
    const top = Math.min(currentY, dragStart.y);

    setCurrentDragRect({ left, top, width, height });
  };

  const handleAreaMouseUp = (e) => {
    if (!isAreaSelectionMode || !dragStart || !currentDragRect) return;

    if (currentDragRect.width > 5 && currentDragRect.height > 5) {
      // 이미지 캡처 로직 (Canvas 활용)
      let capturedImage = null;
      const pageContainer = document.querySelector(`.pdf-page-container[data-page-number="${dragStart.pageNumber}"]`);
      const canvas = pageContainer?.querySelector('canvas');

      if (canvas) {
        const scaleX = canvas.width / dragStart.pageWidth;
        const scaleY = canvas.height / dragStart.pageHeight;
        
        const tempCanvas = document.createElement('canvas');
        tempCanvas.width = currentDragRect.width * scaleX;
        tempCanvas.height = currentDragRect.height * scaleY;
        const ctx = tempCanvas.getContext('2d');
        
        ctx.drawImage(
          canvas,
          currentDragRect.left * scaleX, 
          currentDragRect.top * scaleY,
          currentDragRect.width * scaleX,
          currentDragRect.height * scaleY,
          0, 0, 
          tempCanvas.width, 
          tempCanvas.height
        );
        capturedImage = tempCanvas.toDataURL('image/png');
      }

      const relativeRect = {
        left: (currentDragRect.left / dragStart.pageWidth) * 100,
        top: (currentDragRect.top / dragStart.pageHeight) * 100,
        width: (currentDragRect.width / dragStart.pageWidth) * 100,
        height: (currentDragRect.height / dragStart.pageHeight) * 100
      };

      const popupX = dragStart.pageLeft + currentDragRect.left + (currentDragRect.width / 2);
      const popupY = dragStart.pageTop + currentDragRect.top;

      setSelectionPopup({
        x: popupX,
        y: popupY,
        text: "이미지 영역",
        image: capturedImage,
        type: 'area',
        rects: [relativeRect],
        pageNumber: dragStart.pageNumber
      });
      setSelectedColor(HIGHLIGHT_COLORS[0]);
    }

    setDragStart(null);
    setCurrentDragRect(null);
  };

  // 🤖 로컬 AI 번역 함수
  const handleTranslate = async () => {
    if (!selectionPopup || !selectionPopup.text) return;
    
    setIsTranslating(true);
    try {
      // 모델 로드 (싱글톤 패턴)
      if (!translatorRef.current) {
        translatorRef.current = await pipeline('translation', 'Xenova/nllb-200-distilled-600M');
      }

      // 번역 실행
      const result = await translatorRef.current(selectionPopup.text, {
        src_lang: 'eng_Latn',
        tgt_lang: 'kor_Hang',
      });

      if (result && result[0]) {
        setTranslation(result[0].translation_text);
      }
    } catch (error) {
      console.error("Translation failed:", error);
      setTranslation("번역 모델 로드 실패 (인터넷 연결 확인 필요)");
    } finally {
      setIsTranslating(false);
    }
  };

  // 3. 하이라이트 저장
  const saveHighlight = () => {
    if (!selectionPopup) return;

    const newId = Date.now();
    const newAnnotation = {
      id: newId,
      page: selectionPopup.pageNumber,
      text: selectionPopup.text,
      image: selectionPopup.image, 
      rects: selectionPopup.rects,
      note: noteInput, 
      type: selectionPopup.type, 
      timestamp: new Date().toLocaleString(),
      color: selectedColor.bg,
      borderColor: selectedColor.border, 
      colorHex: selectedColor.hex,
    };

    setAnnotations([...annotations, newAnnotation]);
    setSelectionPopup(null);
    setNoteInput('');
    setTranslation('');
    setActiveAnnotationId(newId);
    
    if (!isAreaSelectionMode) {
      window.getSelection().removeAllRanges();
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      saveHighlight();
    }
  };

  // 4. 메모 수정 및 관리
  const startEditing = (annotation) => {
    setEditingId(annotation.id);
    setEditContent(annotation.note);
  };

  const saveEdit = () => {
    setAnnotations(annotations.map(a => 
      a.id === editingId ? { ...a, note: editContent } : a
    ));
    setEditingId(null);
    setEditContent('');
  };

  const handleHighlightClick = (id) => {
    setActiveAnnotationId(id);
    if (sidebarRefs.current[id]) {
      sidebarRefs.current[id].scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  // 5. 진행상황 저장 (시간 정보 포함)
  const saveProgressToFile = () => {
    if (annotations.length === 0) {
      alert("저장할 진행상황(주석)이 없습니다.");
      return;
    }
    const data = {
      pdfFileName: fileName,
      createdAt: new Date().toISOString(),
      annotations: annotations
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    
    const now = new Date();
    const timestamp = now.toISOString().replace(/[-:T]/g, '').slice(0, 14); // YYYYMMDDHHMMSS 형식

    const link = document.createElement('a');
    link.href = url;
    link.download = `${fileName.replace('.pdf', '')}_progress_${timestamp}.json`;
    
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // 6. 진행상황 불러오기
  const loadProgressFromFile = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const data = JSON.parse(event.target.result);
        if (data.pdfFileName && data.pdfFileName !== fileName) {
          const confirmLoad = window.confirm(
            `이 파일은 '${data.pdfFileName}'용입니다.\n현재 파일('${fileName}')과 다릅니다.\n그래도 불러오시겠습니까?`
          );
          if (!confirmLoad) return;
        }
        if (Array.isArray(data.annotations)) {
          setAnnotations(data.annotations);
          alert("진행상황을 성공적으로 불러왔습니다.");
        }
      } catch (error) {
        alert("파일을 읽는 중 오류가 발생했습니다.");
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  return (
    <div className="flex flex-col h-screen bg-slate-100 font-sans text-slate-800" 
         onMouseMove={isAreaSelectionMode ? handleAreaMouseMove : undefined}
         onMouseUp={isAreaSelectionMode ? handleAreaMouseUp : undefined}
    >
      {/* 헤더 영역 */}
      <header className="bg-white border-b border-gray-200 px-4 py-3 flex items-center justify-between shadow-sm z-50 sticky top-0">
        <div className="flex items-center gap-3">
          <div className="bg-indigo-600 p-2 rounded-lg text-white shadow-md">
            <FileText size={20} />
          </div>
          <div>
            <h1 className="text-lg font-bold text-slate-800">PaperInsight</h1>
            {fileName && <p className="text-xs text-slate-500 max-w-[200px] truncate">{fileName}</p>}
          </div>
        </div>

        {pdfFile && (
          <div className="flex items-center gap-4">
            {/* 줌 컨트롤 */}
            <div className="flex items-center bg-gray-100 rounded-lg p-1 border border-gray-200">
              <button onClick={() => setScale(s => Math.max(s - 0.1, 0.5))} className="p-1.5 hover:bg-white rounded-md transition text-slate-600" title="축소"><ZoomOut size={16} /></button>
              <span className="w-12 text-center text-xs font-mono font-medium">{Math.round(scale * 100)}%</span>
              <button onClick={() => setScale(s => Math.min(s + 0.1, 2.5))} className="p-1.5 hover:bg-white rounded-md transition text-slate-600" title="확대"><ZoomIn size={16} /></button>
            </div>
            
            <div className="h-6 w-px bg-gray-300 mx-2"></div>

            {/* 영역 선택 토글 */}
            <button 
              onClick={() => {
                setIsAreaSelectionMode(!isAreaSelectionMode);
                setSelectionPopup(null); 
              }}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-lg transition text-sm font-medium shadow-sm 
                ${isAreaSelectionMode ? 'bg-indigo-600 text-white ring-2 ring-indigo-300' : 'bg-white text-slate-700 border border-gray-200 hover:bg-gray-50'}`}
              title={isAreaSelectionMode ? "텍스트 선택 모드로 전환" : "그림/영역 선택 모드로 전환"}
            >
              <Crop size={16} />
              {isAreaSelectionMode ? "영역 선택 중" : "영역 선택"}
            </button>

            <div className="h-6 w-px bg-gray-300 mx-2"></div>
            
            {/* 저장/불러오기 버튼 */}
            <button onClick={saveProgressToFile} className="flex items-center gap-2 px-3 py-1.5 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 rounded-lg transition text-sm font-medium shadow-sm">
              <Save size={16} /> 진행 저장
            </button>

            <label className="flex items-center gap-2 px-3 py-1.5 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 rounded-lg transition text-sm font-medium shadow-sm cursor-pointer">
              <FolderOpen size={16} /> 불러오기
              <input type="file" accept=".json" onChange={loadProgressFromFile} className="hidden" ref={jsonInputRef} />
            </label>

            <div className="h-6 w-px bg-gray-300 mx-2"></div>

            <button onClick={() => setShowReport(true)} className="flex items-center gap-2 px-3 py-1.5 bg-slate-800 text-white rounded-lg hover:bg-slate-900 transition text-sm font-medium shadow-sm">
              <Printer size={16} /> 리포트
            </button>
          </div>
        )}
      </header>

      {/* 메인 컨텐츠 */}
      <main className="flex flex-1 overflow-hidden relative">
        {!pdfFile ? (
          // 파일 업로드 화면
          <div className="flex-1 flex flex-col items-center justify-center p-10 bg-slate-50">
            <label className="cursor-pointer group">
              <input type="file" className="hidden" accept=".pdf" onChange={handleFileUpload} />
              <div className="w-96 h-64 border-2 border-dashed border-indigo-200 bg-white rounded-2xl flex flex-col items-center justify-center gap-4 group-hover:border-indigo-500 group-hover:bg-indigo-50 transition-all shadow-sm">
                <div className="p-4 bg-indigo-100 text-indigo-600 rounded-full group-hover:scale-110 transition-transform"><Upload size={32} /></div>
                <div className="text-center">
                  <p className="text-lg font-semibold text-slate-700">논문 PDF 업로드</p>
                  <p className="text-sm text-slate-400 mt-1">클릭하여 파일을 선택하세요</p>
                </div>
              </div>
            </label>
          </div>
        ) : (
          <>
            {/* PDF 뷰어 */}
            <div 
              className={`flex-1 bg-slate-200 overflow-auto relative flex justify-center p-8 scroll-smooth ${isAreaSelectionMode ? 'cursor-crosshair select-none' : ''}`}
              onMouseUp={handleTextSelection} 
            >
              <Document
                file={pdfFile}
                onLoadSuccess={({ numPages }) => setNumPages(numPages)}
                className="flex flex-col gap-6 shadow-2xl"
                loading={<div className="mt-20 text-slate-500 font-medium animate-pulse">문서를 분석 중입니다...</div>}
              >
                {Array.from(new Array(numPages), (el, index) => (
                  <div 
                    key={`page_${index + 1}`} 
                    className="pdf-page-container relative bg-white shadow-md"
                    data-page-number={index + 1}
                    onMouseDown={(e) => handleAreaMouseDown(e, index + 1)}
                  >
                    <Page 
                      pageNumber={index + 1} 
                      scale={scale} 
                      className="bg-white"
                      renderTextLayer={!isAreaSelectionMode} 
                      renderAnnotationLayer={false} 
                    />
                    
                    {/* 영역 드래그 박스 표시 */}
                    {isAreaSelectionMode && dragStart && dragStart.pageNumber === index + 1 && currentDragRect && (
                      <div 
                        className="absolute border-2 border-indigo-500 bg-indigo-200/30 z-50 pointer-events-none"
                        style={{
                          left: currentDragRect.left,
                          top: currentDragRect.top,
                          width: currentDragRect.width,
                          height: currentDragRect.height
                        }}
                      />
                    )}

                    {/* 저장된 하이라이트 표시 */}
                    {annotations
                      .filter(a => a.page === index + 1)
                      .map((annotation, idx) => (
                        <div key={annotation.id} className="absolute inset-0 pointer-events-none z-10">
                          {annotation.rects.map((rect, i) => (
                            <div
                              key={i}
                              className={`absolute cursor-pointer group hover:opacity-70 transition-opacity
                                ${annotation.type === 'area' 
                                  ? `border-2 ${annotation.borderColor} bg-transparent` 
                                  : annotation.color} 
                              `}
                              style={{
                                left: `${rect.left}%`,
                                top: `${rect.top}%`,
                                width: `${rect.width}%`,
                                height: `${rect.height}%`,
                                border: activeAnnotationId === annotation.id ? '2px solid red' : undefined,
                              }}
                              onClick={(e) => {
                                if (!isAreaSelectionMode) {
                                  e.stopPropagation();
                                  handleHighlightClick(annotation.id);
                                }
                              }}
                            >
                              {/* 툴팁 (마우스 오버 시) */}
                              {annotation.note && (
                                <div className="hidden group-hover:flex fixed -translate-y-full -translate-x-1/2 mb-2 w-64 bg-slate-900 text-white text-xs p-3 rounded-lg shadow-2xl z-[9999] flex-col gap-1 pointer-events-none animate-in fade-in zoom-in duration-200"
                                     style={{ marginTop: '-10px' }}>
                                   <div className="flex items-center gap-1 font-bold text-indigo-300 border-b border-gray-600 pb-1 mb-1">
                                      <FileText size={10} /> 메모
                                   </div>
                                  <div className="font-medium leading-relaxed break-words">
                                    {annotation.note}
                                  </div>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      ))
                    }
                  </div>
                ))}
              </Document>

              {/* 팝업 메뉴 */}
              {selectionPopup && (
                <div 
                  className="fixed z-50 bg-slate-800 text-white rounded-lg shadow-2xl p-3 w-80 animate-in fade-in zoom-in duration-200"
                  style={{ 
                    top: selectionPopup.y - 160 > 0 ? selectionPopup.y - 160 : selectionPopup.y + 20, 
                    left: Math.max(20, selectionPopup.x - 160) 
                  }}
                  onMouseDown={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center gap-2 mb-2 text-xs font-bold text-indigo-300 uppercase">
                    {selectionPopup.type === 'area' ? <Crop size={12} /> : <Highlighter size={12} />}
                    {selectionPopup.type === 'area' ? '영역 선택됨' : '문장 선택됨'} (P.{selectionPopup.pageNumber})
                  </div>
                  
                  {selectionPopup.type === 'text' && (
                    <div className="text-xs text-gray-300 italic truncate mb-3 border-l-2 border-indigo-500 pl-2">"{selectionPopup.text}"</div>
                  )}
                  
                  <input
                    type="text"
                    placeholder="메모 입력 (선택 사항 / Enter로 저장)"
                    className="w-full text-sm bg-slate-700 border border-slate-600 rounded px-2 py-1.5 mb-3 focus:outline-none focus:border-indigo-500 text-white placeholder-gray-500"
                    value={noteInput}
                    onChange={(e) => setNoteInput(e.target.value)}
                    onKeyDown={handleKeyDown} 
                    autoFocus
                  />

                  {/* 🤖 번역 버튼 (텍스트 모드만) */}
                  {selectionPopup.type === 'text' && (
                    <div className="mb-3">
                      <button 
                        onClick={handleTranslate}
                        disabled={isTranslating}
                        className="flex items-center gap-2 px-3 py-1.5 w-full text-xs bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-md transition justify-center font-medium"
                      >
                        {isTranslating ? <Loader2 size={12} className="animate-spin" /> : <Languages size={12} />}
                        {isTranslating ? "AI가 번역 중입니다..." : "AI 번역 (English → Korean)"}
                      </button>
                      {translation && (
                        <div className="mt-2 p-2 bg-indigo-600 text-white text-xs rounded-md relative group animate-in fade-in slide-in-from-top-1">
                          <p className="leading-relaxed">{translation}</p>
                          <button 
                            onClick={() => setNoteInput(translation)}
                            className="absolute top-1 right-1 p-1 bg-indigo-500 hover:bg-indigo-400 rounded text-white opacity-0 group-hover:opacity-100 transition"
                            title="메모로 복사"
                          >
                            <Copy size={10} />
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="flex gap-2 mb-3 justify-center bg-slate-700/50 p-2 rounded-lg">
                    {HIGHLIGHT_COLORS.map((color) => (
                      <button
                        key={color.id}
                        onClick={() => setSelectedColor(color)}
                        className={`w-6 h-6 rounded-full ${color.bg} border-2 transition-transform hover:scale-110 ${selectedColor.id === color.id ? 'border-white scale-110 shadow-lg ring-2 ring-offset-1 ring-offset-slate-800 ring-white' : 'border-transparent opacity-70 hover:opacity-100'}`}
                        title={color.label}
                      />
                    ))}
                  </div>
                  <div className="flex justify-end gap-2">
                    <button onClick={() => setSelectionPopup(null)} className="px-3 py-1 text-xs text-gray-400 hover:text-white">취소</button>
                    <button onClick={saveHighlight} className="px-3 py-1 text-xs bg-indigo-600 hover:bg-indigo-500 text-white rounded font-medium flex items-center gap-1"><Plus size={12} /> 저장</button>
                  </div>
                  <div className="absolute left-1/2 -translate-x-1/2 -bottom-2 w-4 h-4 bg-slate-800 rotate-45 transform"></div>
                </div>
              )}
            </div>

            {/* 사이드바 (주석 목록) */}
            <div className="w-80 bg-white border-l border-gray-200 flex flex-col z-30 shadow-xl">
              <div className="p-5 border-b border-gray-100 flex justify-between items-center bg-gray-50">
                <h3 className="font-bold text-slate-800 flex items-center gap-2">
                  <Highlighter className="text-indigo-600" size={18} />
                  하이라이트
                </h3>
                <span className="bg-indigo-100 text-indigo-700 text-xs font-bold px-2 py-1 rounded-full">
                  {annotations.length}개
                </span>
              </div>
              
              <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-gray-50/50">
                {annotations.length === 0 ? (
                  <div className="text-center py-20 text-gray-400">
                    <p className="text-sm">중요한 문장이나 그림을<br/>드래그하여 표시해보세요.</p>
                  </div>
                ) : (
                  annotations.map((item) => (
                    <div 
                      key={item.id} 
                      ref={(el) => (sidebarRefs.current[item.id] = el)}
                      onClick={() => handleHighlightClick(item.id)}
                      className={`bg-white border rounded-xl p-4 shadow-sm transition group relative cursor-pointer
                        ${activeAnnotationId === item.id ? 'border-indigo-500 ring-2 ring-indigo-200 shadow-md' : 'border-gray-200 hover:shadow-md'}
                      `}
                    >
                      <div className="absolute top-2 right-2 flex gap-1 z-10 opacity-0 group-hover:opacity-100 transition">
                        <button onClick={(e) => { e.stopPropagation(); startEditing(item); }} className="p-1 text-gray-400 hover:text-indigo-600 hover:bg-indigo-50 rounded"><Edit3 size={14} /></button>
                        <button onClick={(e) => { e.stopPropagation(); setAnnotations(annotations.filter(a => a.id !== item.id)); }} className="p-1 text-gray-400 hover:text-red-500 hover:bg-red-50 rounded"><Trash2 size={14} /></button>
                      </div>
                      
                      {/* 사이드바 아이템 내용 (이미지 or 텍스트) */}
                      <div className={`${item.color} px-2 py-1 rounded mb-2 mt-1 inline-block`}>
                        {item.type === 'area' && item.image ? (
                          <div className="mt-1 mb-1">
                            <div className="flex items-center gap-1 text-xs text-slate-500 mb-1"><Crop size={10}/> 이미지 영역</div>
                            <img src={item.image} alt="Captured Area" className="max-w-full h-auto rounded border border-slate-300 shadow-sm" />
                          </div>
                        ) : (
                          <p className="text-sm font-serif text-slate-800 line-clamp-3 leading-relaxed flex items-center gap-2">
                            "{item.text}"
                          </p>
                        )}
                      </div>
                      
                      {editingId === item.id ? (
                        <div className="mt-2" onClick={(e) => e.stopPropagation()}>
                          <textarea
                            value={editContent}
                            onChange={(e) => setEditContent(e.target.value)}
                            className="w-full text-sm border border-indigo-300 rounded p-2 mb-2 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            rows={3}
                            autoFocus
                          />
                          <div className="flex justify-end gap-2">
                            <button onClick={(e) => { e.stopPropagation(); setEditingId(null); }} className="text-xs text-gray-500 hover:text-gray-800 px-2 py-1">취소</button>
                            <button onClick={(e) => { e.stopPropagation(); saveEdit(); }} className="text-xs bg-indigo-600 text-white px-2 py-1 rounded hover:bg-indigo-700">저장</button>
                          </div>
                        </div>
                      ) : (
                        item.note && (
                          <div className="flex gap-2 items-start mt-1 pl-1">
                            <span className="text-indigo-400 mt-0.5">↳</span>
                            <p className="text-xs text-slate-600 bg-slate-100 px-2 py-1 rounded w-full">{item.note}</p>
                          </div>
                        )
                      )}
                      
                      <div className="mt-2 text-[10px] text-gray-400 flex justify-between">
                        <span>P.{item.page}</span>
                        <span>{item.timestamp}</span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* 리포트 모달 (인쇄용) */}
            {showReport && (
              <div className="fixed inset-0 bg-black/50 z-[9999] flex items-center justify-center overflow-y-auto p-4 animate-in fade-in duration-200">
                <div className="bg-white rounded-xl shadow-2xl w-full max-w-4xl my-8 flex flex-col max-h-[90vh] relative">
                  <div className="p-6 border-b border-gray-200 flex justify-between items-center sticky top-0 bg-white rounded-t-xl z-10">
                    <h2 className="text-xl font-bold text-slate-800 flex items-center gap-2"><FileText className="text-indigo-600" /> 논문 분석 리포트</h2>
                    <div className="flex gap-3">
                      <button onClick={() => window.print()} className="flex items-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-medium transition"><Printer size={18} /> PDF 인쇄/저장</button>
                      <button onClick={() => setShowReport(false)} className="p-2 text-gray-400 hover:bg-gray-100 rounded-lg"><X size={24} /></button>
                    </div>
                  </div>
                  <div id="report-container" className="p-10 overflow-y-auto bg-white">
                    <div className="text-center border-b-2 border-gray-800 pb-6 mb-8">
                      <h1 className="text-3xl font-serif font-bold text-slate-900 mb-2">{fileName}</h1>
                      <p className="text-slate-500">분석 일시: {new Date().toLocaleString()}</p>
                    </div>
                    <div className="space-y-8">
                      {annotations.length === 0 ? (
                        <p className="text-center text-gray-400 py-10">작성된 분석 내용이 없습니다.</p>
                      ) : (
                        annotations.sort((a,b) => a.page - b.page).map((item) => (
                          <div key={item.id} className="flex gap-6 break-inside-avoid">
                            <div className="w-16 flex-shrink-0 text-right font-bold text-slate-400 pt-1">P.{item.page}</div>
                            <div className="flex-1 border-l-2 border-indigo-100 pl-6 pb-6">
                              <div className={`bg-yellow-50 px-4 py-3 rounded-lg mb-3 relative`}>
                                <span className="absolute -left-6 top-4 w-2 h-2 rounded-full bg-indigo-400"></span>
                                {item.type === 'area' && item.image ? (
                                  <img src={item.image} alt="Area" className="max-w-md rounded border border-slate-300 shadow-sm" />
                                ) : (
                                  <p className="font-serif text-slate-800 italic leading-relaxed flex items-center gap-2">
                                    "{item.text}"
                                  </p>
                                )}
                              </div>
                              {item.note && (
                                <div className="bg-slate-50 p-4 rounded-lg border border-slate-100">
                                  <h4 className="text-xs font-bold text-indigo-600 mb-1 uppercase tracking-wider">Note</h4>
                                  <p className="text-slate-700 text-sm whitespace-pre-wrap">{item.note}</p>
                                </div>
                              )}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}