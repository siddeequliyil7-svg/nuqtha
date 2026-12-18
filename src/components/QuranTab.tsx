import React, { useState } from 'react';
import { SAMPLE_QURAN_VERSES } from '../data/islamicData';
import { BookOpen, Sparkles, Bookmark, Volume2, Share2, Loader2, Check } from 'lucide-react';

interface QuranTabProps {
  onSaveToJournal: (title: string, content: string, surahRef: string, ayatRef: string, aiReflection?: string) => void;
}

export const QuranTab: React.FC<QuranTabProps> = ({ onSaveToJournal }) => {
  const [selectedVerse, setSelectedVerse] = useState(SAMPLE_QURAN_VERSES[0]);
  const [aiReflection, setAiReflection] = useState<string>('');
  const [loadingAi, setLoadingAi] = useState<boolean>(false);
  const [savedSuccess, setSavedSuccess] = useState<boolean>(false);

  const handleGenerateReflection = async (verse: typeof SAMPLE_QURAN_VERSES[0]) => {
    setLoadingAi(true);
    setAiReflection('');
    try {
      const prompt = `Provide a deep spiritual reflection (Tadabbur), lessons for daily life, and linguistic appreciation of Surah ${verse.surahName} (${verse.surahNumber}), Verse ${verse.ayatNumber}: "${verse.translation}" (${verse.arabic}). Keep it inspiring, concise, and beautifully formatted in 3 short paragraphs.`;
      
      const res = await fetch('/api/ai/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, systemInstruction: 'You are an insightful Islamic scholar providing profound spiritual reflections (Tadabbur).' })
      });
      const data = await res.json();
      if (data.text) {
        setAiReflection(data.text);
      } else {
        setAiReflection('Could not generate reflection at this time.');
      }
    } catch (e) {
      setAiReflection('Error generating AI reflection. Please try again.');
    } finally {
      setLoadingAi(false);
    }
  };

  const handleSave = () => {
    onSaveToJournal(
      `Reflection on ${selectedVerse.surahName} [${selectedVerse.surahNumber}:${selectedVerse.ayatNumber}]`,
      selectedVerse.translation,
      selectedVerse.surahName,
      `${selectedVerse.surahNumber}:${selectedVerse.ayatNumber}`,
      aiReflection
    );
    setSavedSuccess(true);
    setTimeout(() => setSavedSuccess(false), 2500);
  };

  return (
    <div className="space-y-8 pb-12">
      {/* Hero Header */}
      <div className="bg-gradient-to-r from-emerald-900/40 via-teal-900/30 to-slate-900/50 border border-emerald-800/30 rounded-3xl p-6 sm:p-10 shadow-xl relative overflow-hidden">
        <div className="absolute right-0 top-0 translate-x-12 -translate-y-12 w-64 h-64 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none"></div>
        <div className="relative z-10 max-w-2xl">
          <span className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full bg-emerald-500/20 text-emerald-300 text-xs font-semibold mb-4 border border-emerald-500/30">
            <BookOpen className="w-3.5 h-3.5" />
            <span>Quranic Wisdom & Tadabbur</span>
          </span>
          <h2 className="text-2xl sm:text-4xl font-bold text-white tracking-tight font-serif mb-3">
            "And We have certainly made the Quran easy for remembrance"
          </h2>
          <p className="text-slate-300 text-sm sm:text-base leading-relaxed">
            Reflect upon the words of the Creator, explore deep meanings, and connect your heart to divine guidance.
          </p>
        </div>
      </div>

      {/* Verses Grid & Selector */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Left: Verse list */}
        <div className="space-y-4">
          <h3 className="text-sm font-semibold text-slate-400 uppercase tracking-wider px-1">Curated Reflections</h3>
          <div className="space-y-3">
            {SAMPLE_QURAN_VERSES.map((v, idx) => {
              const isSelected = selectedVerse.surahNumber === v.surahNumber && selectedVerse.ayatNumber === v.ayatNumber;
              return (
                <div
                  key={idx}
                  onClick={() => {
                    setSelectedVerse(v);
                    setAiReflection('');
                  }}
                  className={`p-4 rounded-2xl cursor-pointer transition-all border ${
                    isSelected
                      ? 'bg-emerald-950/40 border-emerald-500/60 shadow-lg shadow-emerald-950/50'
                      : 'bg-slate-900/60 border-slate-800 hover:border-slate-700 hover:bg-slate-900'
                  }`}
                >
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-semibold text-emerald-400">
                      Surah {v.surahName} ({v.surahNumber}:{v.ayatNumber})
                    </span>
                    <span className="text-xs text-slate-500">Ayat</span>
                  </div>
                  <p className="text-slate-200 text-sm font-serif line-clamp-1 mb-1" dir="rtl">
                    {v.arabic}
                  </p>
                  <p className="text-slate-400 text-xs line-clamp-2">{v.translation}</p>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right: Selected Verse Deep Dive */}
        <div className="lg:col-span-2 bg-slate-900/80 border border-slate-800 rounded-3xl p-6 sm:p-8 shadow-xl flex flex-col justify-between">
          <div className="space-y-6">
            <div className="flex items-center justify-between border-b border-slate-800 pb-4">
              <div>
                <span className="text-xs font-semibold uppercase tracking-wider text-emerald-400">
                  Surah {selectedVerse.surahName} • Verse {selectedVerse.ayatNumber}
                </span>
                <h3 className="text-xl font-bold text-white font-serif mt-1">Divine Revelation</h3>
              </div>
              <div className="flex items-center space-x-2">
                <button
                  onClick={handleSave}
                  className="flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium border border-slate-700 transition"
                  title="Save to Spiritual Journal"
                >
                  {savedSuccess ? <Check className="w-4 h-4 text-emerald-400" /> : <Bookmark className="w-4 h-4 text-emerald-400" />}
                  <span>{savedSuccess ? 'Saved!' : 'Save'}</span>
                </button>
              </div>
            </div>

            {/* Arabic Text */}
            <div className="bg-slate-950/60 border border-emerald-900/30 rounded-2xl p-6 text-center">
              <p className="text-2xl sm:text-3xl font-serif text-emerald-200 leading-loose" dir="rtl">
                {selectedVerse.arabic}
              </p>
            </div>

            {/* Translation */}
            <div className="space-y-2">
              <h4 className="text-xs font-semibold text-slate-400 uppercase tracking-wider">Translation</h4>
              <p className="text-slate-200 text-base sm:text-lg leading-relaxed font-medium">
                "{selectedVerse.translation}"
              </p>
            </div>

            {/* Traditional Tafseer */}
            <div className="space-y-2">
              <h4 className="text-xs font-semibold text-slate-400 uppercase tracking-wider">Traditional Note</h4>
              <p className="text-slate-300 text-sm leading-relaxed bg-slate-950/40 p-4 rounded-xl border border-slate-800/80">
                {selectedVerse.tafseer}
              </p>
            </div>

            {/* AI Tadabbur Section */}
            <div className="border-t border-slate-800 pt-6 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-2">
                  <div className="w-7 h-7 rounded-lg bg-emerald-500/20 flex items-center justify-center text-emerald-400">
                    <Sparkles className="w-4 h-4" />
                  </div>
                  <h4 className="text-sm font-semibold text-white">AI Tadabbur & Reflection</h4>
                </div>
                {!aiReflection && (
                  <button
                    onClick={() => handleGenerateReflection(selectedVerse)}
                    disabled={loadingAi}
                    className="flex items-center space-x-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-md transition disabled:opacity-50"
                  >
                    {loadingAi ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Reflecting...</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="w-4 h-4" />
                        <span>Generate AI Reflection</span>
                      </>
                    )}
                  </button>
                )}
              </div>

              {loadingAi && (
                <div className="p-6 rounded-2xl bg-slate-950/60 border border-slate-800 flex items-center justify-center space-x-3 text-emerald-400">
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span className="text-sm">Synthesizing spiritual insights and lessons...</span>
                </div>
              )}

              {aiReflection && (
                <div className="p-5 rounded-2xl bg-emerald-950/20 border border-emerald-900/40 text-slate-200 text-sm leading-relaxed space-y-3">
                  <div className="whitespace-pre-line">{aiReflection}</div>
                  <div className="flex justify-end pt-2">
                    <button
                      onClick={() => handleGenerateReflection(selectedVerse)}
                      className="text-xs text-emerald-400 hover:text-emerald-300 flex items-center space-x-1"
                    >
                      <Sparkles className="w-3 h-3" />
                      <span>Regenerate Reflection</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
