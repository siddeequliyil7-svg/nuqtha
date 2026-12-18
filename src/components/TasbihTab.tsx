import React, { useState } from 'react';
import { TASBIH_PRESETS } from '../data/islamicData';
import { TasbihPreset } from '../types';
import { CircleDot, RotateCcw, Volume2, VolumeX, Sparkles, Trophy } from 'lucide-react';

export const TasbihTab: React.FC = () => {
  const [selectedPreset, setSelectedPreset] = useState<TasbihPreset>(TASBIH_PRESETS[0]);
  const [count, setCount] = useState<number>(0);
  const [totalCount, setTotalCount] = useState<number>(142);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);

  const handleIncrement = () => {
    setCount(prev => prev + 1);
    setTotalCount(prev => prev + 1);

    if (soundEnabled && 'vibrate' in navigator) {
      navigator.vibrate(35);
    }
  };

  const handleReset = () => {
    setCount(0);
  };

  const progress = Math.min(100, (count / selectedPreset.target) * 100);

  return (
    <div className="space-y-8 pb-12 max-w-4xl mx-auto">
      {/* Header */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-3xl p-6 sm:p-8 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <span className="text-xs font-semibold text-emerald-400 uppercase tracking-wider flex items-center space-x-1.5 mb-2">
            <CircleDot className="w-3.5 h-3.5" />
            <span>Digital Tasbih & Remembrance</span>
          </span>
          <h2 className="text-2xl font-bold text-white font-serif">Dhikr Companion</h2>
          <p className="text-slate-400 text-sm mt-1">Keep your tongue moist with the remembrance of Allah.</p>
        </div>
        <button
          onClick={() => setSoundEnabled(!soundEnabled)}
          className="flex items-center space-x-2 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium border border-slate-700 self-start sm:self-auto"
        >
          {soundEnabled ? <Volume2 className="w-4 h-4 text-emerald-400" /> : <VolumeX className="w-4 h-4 text-slate-500" />}
          <span>{soundEnabled ? 'Haptics Enabled' : 'Haptics Muted'}</span>
        </button>
      </div>

      {/* Preset Selector */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {TASBIH_PRESETS.map((preset) => {
          const isSelected = selectedPreset.id === preset.id;
          return (
            <button
              key={preset.id}
              onClick={() => {
                setSelectedPreset(preset);
                setCount(0);
              }}
              className={`p-3 rounded-2xl text-left transition border flex flex-col justify-between ${
                isSelected
                  ? 'bg-emerald-950/60 border-emerald-500 shadow-lg shadow-emerald-950/50'
                  : 'bg-slate-900/60 border-slate-800 hover:border-slate-700'
              }`}
            >
              <span className="text-xs font-serif font-bold text-emerald-300 line-clamp-1" dir="rtl">
                {preset.arabic}
              </span>
              <span className="text-xs font-medium text-white mt-2 line-clamp-1">{preset.transliteration}</span>
              <span className="text-[10px] text-slate-400 mt-1">Goal: {preset.target}</span>
            </button>
          );
        })}
      </div>

      {/* Main Counter Ring Card */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-3xl p-8 sm:p-12 shadow-2xl flex flex-col items-center justify-center text-center relative overflow-hidden">
        <div className="absolute inset-0 bg-gradient-to-b from-emerald-500/5 to-transparent pointer-events-none"></div>
        
        {/* Current Dhikr Display */}
        <div className="mb-8 space-y-2 z-10">
          <p className="text-3xl sm:text-5xl font-serif text-emerald-200 font-bold tracking-wide" dir="rtl">
            {selectedPreset.arabic}
          </p>
          <p className="text-lg font-semibold text-white">{selectedPreset.transliteration}</p>
          <p className="text-sm text-slate-400 italic">"{selectedPreset.translation}"</p>
        </div>

        {/* Big Clickable Counter Button */}
        <div className="relative z-10 my-6">
          <button
            onClick={handleIncrement}
            className="w-56 h-56 sm:w-64 sm:h-64 rounded-full bg-gradient-to-br from-emerald-600 to-teal-800 hover:from-emerald-500 hover:to-teal-700 active:scale-95 shadow-2xl shadow-emerald-900/60 border-4 border-emerald-400/30 flex flex-col items-center justify-center transition select-none group"
          >
            <span className="text-5xl sm:text-7xl font-extrabold text-white font-serif tracking-tight">
              {count}
            </span>
            <span className="text-xs font-medium text-emerald-200 uppercase tracking-widest mt-2 group-hover:scale-105 transition">
              Tap to Count
            </span>
          </button>
        </div>

        {/* Progress & Reset Toolbar */}
        <div className="w-full max-w-md space-y-4 z-10 mt-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Progress: {count} / {selectedPreset.target}</span>
            <span>{Math.round(progress)}%</span>
          </div>
          <div className="w-full h-2 rounded-full bg-slate-950 overflow-hidden border border-slate-800">
            <div
              className="h-full bg-gradient-to-r from-emerald-500 to-teal-400 transition-all duration-300"
              style={{ width: `${progress}%` }}
            ></div>
          </div>

          <div className="flex items-center justify-between pt-4">
            <button
              onClick={handleReset}
              className="flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-medium border border-slate-700 transition"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Current</span>
            </button>
            <div className="flex items-center space-x-2 text-xs text-emerald-400 font-semibold bg-emerald-950/60 px-3 py-2 rounded-xl border border-emerald-900/40">
              <Trophy className="w-4 h-4" />
              <span>Total Session Dhikr: {totalCount}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
