import React, { useState, useRef } from 'react';
import { ARABIC_LETTERS } from '../data/islamicData';
import { Sparkles, Volume2, RotateCcw, Download, Brush, Layers } from 'lucide-react';
import { ArabicLetter } from '../types';

export const ArabicTab: React.FC = () => {
  const [selectedLetter, setSelectedLetter] = useState<ArabicLetter>(ARABIC_LETTERS[1]); // Ba
  const [activeSubTab, setActiveSubTab] = useState<'letters' | 'calligraphy'>('letters');

  // Calligraphy Canvas State
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [isDrawing, setIsDrawing] = useState(false);
  const [brushColor, setBrushColor] = useState('#10b981'); // Emerald
  const [brushSize, setBrushSize] = useState(6);
  const [bgStyle, setBgStyle] = useState<'dark' | 'grid' | 'cream'>('dark');

  // Canvas drawing handlers
  const startDrawing = (e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    const x = 'touches' in e ? e.touches[0].clientX - rect.left : e.clientX - rect.left;
    const y = 'touches' in e ? e.touches[0].clientY - rect.top : e.clientY - rect.top;

    ctx.beginPath();
    ctx.moveTo(x, y);
    setIsDrawing(true);
  };

  const draw = (e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>) => {
    if (!isDrawing) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    const x = 'touches' in e ? e.touches[0].clientX - rect.left : e.clientX - rect.left;
    const y = 'touches' in e ? e.touches[0].clientY - rect.top : e.clientY - rect.top;

    ctx.strokeStyle = brushColor;
    ctx.lineWidth = brushSize;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineTo(x, y);
    ctx.stroke();
  };

  const stopDrawing = () => {
    setIsDrawing(false);
  };

  const clearCanvas = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  };

  const downloadCanvas = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const link = document.createElement('a');
    link.download = 'nuqtha-calligraphy.png';
    link.href = canvas.toDataURL();
    link.click();
  };

  return (
    <div className="space-y-8 pb-12">
      {/* Header & Sub-switcher */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 bg-slate-900/80 border border-slate-800 rounded-3xl p-6 sm:p-8">
        <div>
          <span className="text-xs font-semibold text-emerald-400 uppercase tracking-wider flex items-center space-x-1.5 mb-2">
            <Sparkles className="w-3.5 h-3.5" />
            <span>Nuqtha (The Dot) Script & Art</span>
          </span>
          <h2 className="text-2xl font-bold text-white font-serif">Arabic Alphabet & Calligraphy Studio</h2>
          <p className="text-slate-400 text-sm mt-1">Master articulation points (Makhraj), letter forms, and practice Arabic penmanship.</p>
        </div>
        <div className="flex items-center space-x-2 bg-slate-950 p-1.5 rounded-2xl border border-slate-800 self-start sm:self-auto">
          <button
            onClick={() => setActiveSubTab('letters')}
            className={`px-4 py-2 rounded-xl text-xs font-semibold transition ${
              activeSubTab === 'letters'
                ? 'bg-emerald-600 text-white shadow-md'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            Letter Explorer
          </button>
          <button
            onClick={() => setActiveSubTab('calligraphy')}
            className={`px-4 py-2 rounded-xl text-xs font-semibold transition ${
              activeSubTab === 'calligraphy'
                ? 'bg-emerald-600 text-white shadow-md'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            Calligraphy Canvas
          </button>
        </div>
      </div>

      {activeSubTab === 'letters' ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* Left: Alphabet Grid */}
          <div className="bg-slate-900/80 border border-slate-800 rounded-3xl p-6 shadow-xl lg:col-span-1">
            <h3 className="text-sm font-semibold text-slate-400 uppercase tracking-wider mb-4">The 28 Letters (Ḥurūf)</h3>
            <div className="grid grid-cols-4 sm:grid-cols-6 lg:grid-cols-4 gap-2.5 max-h-[600px] overflow-y-auto pr-1">
              {ARABIC_LETTERS.map((item, idx) => {
                const isSelected = selectedLetter.letter === item.letter;
                return (
                  <button
                    key={idx}
                    onClick={() => setSelectedLetter(item)}
                    className={`aspect-square rounded-2xl flex flex-col items-center justify-center transition border ${
                      isSelected
                        ? 'bg-emerald-600 border-emerald-400 text-white shadow-lg shadow-emerald-950/60'
                        : 'bg-slate-950/60 border-slate-800/80 text-slate-200 hover:border-slate-700 hover:bg-slate-800'
                    }`}
                  >
                    <span className="text-xl font-serif font-bold">{item.letter}</span>
                    <span className="text-[10px] opacity-75">{item.translit}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right: Selected Letter Detail */}
          <div className="bg-slate-900/80 border border-slate-800 rounded-3xl p-6 sm:p-8 shadow-xl lg:col-span-2 space-y-8">
            <div className="flex items-center justify-between border-b border-slate-800 pb-4">
              <div>
                <span className="text-xs font-semibold text-emerald-400 uppercase tracking-wider">Letter Spotlight</span>
                <h3 className="text-2xl font-bold text-white font-serif mt-1">{selectedLetter.name} ({selectedLetter.translit})</h3>
              </div>
              <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-emerald-500/20 to-teal-600/20 border border-emerald-500/30 flex items-center justify-center text-3xl font-serif text-emerald-200">
                {selectedLetter.letter}
              </div>
            </div>

            {/* Connecting Forms */}
            <div className="space-y-3">
              <h4 className="text-xs font-semibold text-slate-400 uppercase tracking-wider">Positional Forms (Connecting)</h4>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                <div className="bg-slate-950/60 border border-slate-800 p-4 rounded-2xl text-center">
                  <span className="text-xs text-slate-400 block mb-1">Isolated</span>
                  <span className="text-2xl font-serif text-emerald-300">{selectedLetter.isolated}</span>
                </div>
                <div className="bg-slate-950/60 border border-slate-800 p-4 rounded-2xl text-center">
                  <span className="text-xs text-slate-400 block mb-1">Initial</span>
                  <span className="text-2xl font-serif text-emerald-300">{selectedLetter.initial}</span>
                </div>
                <div className="bg-slate-950/60 border border-slate-800 p-4 rounded-2xl text-center">
                  <span className="text-xs text-slate-400 block mb-1">Medial</span>
                  <span className="text-2xl font-serif text-emerald-300">{selectedLetter.medial}</span>
                </div>
                <div className="bg-slate-950/60 border border-slate-800 p-4 rounded-2xl text-center">
                  <span className="text-xs text-slate-400 block mb-1">Final</span>
                  <span className="text-2xl font-serif text-emerald-300">{selectedLetter.final}</span>
                </div>
              </div>
            </div>

            {/* Articulation Point (Makhraj) */}
            <div className="bg-slate-950/40 border border-slate-800 rounded-2xl p-5 space-y-2">
              <div className="flex items-center space-x-2 text-emerald-400 text-xs font-semibold uppercase tracking-wider">
                <Layers className="w-4 h-4" />
                <span>Articulation Point (Makhraj Al-Hروف)</span>
              </div>
              <p className="text-white text-base font-medium">{selectedLetter.makhraj}</p>
              <p className="text-slate-400 text-xs">Pronunciation guide: {selectedLetter.audioExample}</p>
            </div>
          </div>
        </div>
      ) : (
        /* Calligraphy Canvas Studio */
        <div className="bg-slate-900/80 border border-slate-800 rounded-3xl p-6 sm:p-8 shadow-xl space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-slate-800 pb-4">
            <div>
              <h3 className="text-lg font-bold text-white font-serif flex items-center space-x-2">
                <Brush className="w-5 h-5 text-emerald-400" />
                <span>Arabic Calligraphy & Penmanship Board</span>
              </h3>
              <p className="text-slate-400 text-xs mt-1">Practice writing Arabic letters, Bismillah, or Quranic quotes smoothly.</p>
            </div>

            {/* Toolbar */}
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center space-x-1.5 bg-slate-950 px-3 py-1.5 rounded-xl border border-slate-800">
                <span className="text-xs text-slate-400">Color:</span>
                {['#10b981', '#38bdf8', '#f59e0b', '#ec4899', '#ffffff'].map(col => (
                  <button
                    key={col}
                    onClick={() => setBrushColor(col)}
                    className={`w-5 h-5 rounded-full border ${brushColor === col ? 'scale-125 border-white' : 'border-transparent'}`}
                    style={{ backgroundColor: col }}
                  />
                ))}
              </div>

              <div className="flex items-center space-x-2 bg-slate-950 px-3 py-1.5 rounded-xl border border-slate-800 text-xs text-slate-300">
                <span>Size:</span>
                <input
                  type="range"
                  min="2"
                  max="20"
                  value={brushSize}
                  onChange={e => setBrushSize(Number(e.target.value))}
                  className="w-20 accent-emerald-500"
                />
              </div>

              <button
                onClick={clearCanvas}
                className="flex items-center space-x-1 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium border border-slate-700"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Clear</span>
              </button>

              <button
                onClick={downloadCanvas}
                className="flex items-center space-x-1 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-md"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download</span>
              </button>
            </div>
          </div>

          {/* Canvas Area */}
          <div className="relative w-full overflow-hidden rounded-2xl border border-slate-800 bg-slate-950 flex justify-center">
            <canvas
              ref={canvasRef}
              width={900}
              height={450}
              onMouseDown={startDrawing}
              onMouseMove={draw}
              onMouseUp={stopDrawing}
              onMouseLeave={stopDrawing}
              onTouchStart={startDrawing}
              onTouchMove={draw}
              onTouchEnd={stopDrawing}
              className="cursor-crosshair touch-none w-full max-w-full h-auto bg-[radial-gradient(#1e293b_1px,transparent_1px)] [background-size:24px_24px]"
            />
          </div>
          <p className="text-center text-xs text-slate-500">Use your mouse or touch screen to draw Arabic letters and calligraphy strokes.</p>
        </div>
      )}
    </div>
  );
};
