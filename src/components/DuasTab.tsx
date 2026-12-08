import React, { useState } from 'react';
import { SAMPLE_DUAS, SAMPLE_HADITHS } from '../data/islamicData';
import { HeartHandshake, BookOpen, Search, Bookmark, Check } from 'lucide-react';

interface DuasTabProps {
  onSaveToJournal: (title: string, content: string, surahRef: string, ayatRef: string) => void;
}

export const DuasTab: React.FC<DuasTabProps> = ({ onSaveToJournal }) => {
  const [subTab, setSubTab] = useState<'duas' | 'hadiths'>('duas');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [savedId, setSavedId] = useState<string | null>(null);

  const categories = ['All', 'Morning & Evening', 'Prayer', 'Forgiveness', 'Protection', 'Daily Life'];

  const filteredDuas = SAMPLE_DUAS.filter(d => {
    const matchesSearch = d.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
      d.translation.toLowerCase().includes(searchQuery.toLowerCase());
    const matchesCat = selectedCategory === 'All' || d.category === selectedCategory;
    return matchesSearch && matchesCat;
  });

  const filteredHadiths = SAMPLE_HADITHS.filter(h =>
    h.english.toLowerCase().includes(searchQuery.toLowerCase()) ||
    h.explanation.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const handleSaveDua = (title: string, translation: string, ref: string) => {
    onSaveToJournal(`Dua: ${title}`, `"${translation}"\n\nReference: ${ref}`, '', '');
    setSavedId(title);
    setTimeout(() => setSavedId(null), 2000);
  };

  return (
    <div className="space-y-8 pb-12">
      {/* Header & Sub-switcher */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 bg-slate-900/80 border border-slate-800 rounded-3xl p-6 sm:p-8">
        <div>
          <span className="text-xs font-semibold text-emerald-400 uppercase tracking-wider flex items-center space-x-1.5 mb-2">
            <HeartHandshake className="w-3.5 h-3.5" />
            <span>Fortress of the Muslim & Prophetic Wisdom</span>
          </span>
          <h2 className="text-2xl font-bold text-white font-serif">Duas & Hadiths Collection</h2>
          <p className="text-slate-400 text-sm mt-1">Authentic supplications and foundational Hadiths for daily spiritual fortification.</p>
        </div>
        <div className="flex items-center space-x-2 bg-slate-950 p-1.5 rounded-2xl border border-slate-800 self-start sm:self-auto">
          <button
            onClick={() => setSubTab('duas')}
            className={`px-4 py-2 rounded-xl text-xs font-semibold transition ${
              subTab === 'duas' ? 'bg-emerald-600 text-white shadow-md' : 'text-slate-400 hover:text-white'
            }`}
          >
            Duas (Supplications)
          </button>
          <button
            onClick={() => setSubTab('hadiths')}
            className={`px-4 py-2 rounded-xl text-xs font-semibold transition ${
              subTab === 'hadiths' ? 'bg-emerald-600 text-white shadow-md' : 'text-slate-400 hover:text-white'
            }`}
          >
            Nawawi Hadiths
          </button>
        </div>
      </div>

      {/* Search & Categories */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
        <div className="relative flex-1 w-full max-w-md">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
          <input
            type="text"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder={subTab === 'duas' ? 'Search duas by title or meaning...' : 'Search hadiths...'}
            className="w-full bg-slate-900 border border-slate-800 rounded-xl pl-10 pr-4 py-2.5 text-white text-sm focus:outline-none focus:border-emerald-500"
          />
        </div>

        {subTab === 'duas' && (
          <div className="flex flex-wrap gap-1.5 w-full sm:w-auto">
            {categories.map(cat => (
              <button
                key={cat}
                onClick={() => setSelectedCategory(cat)}
                className={`px-3 py-1.5 rounded-xl text-xs font-medium transition ${
                  selectedCategory === cat
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-900 border border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Content List */}
      {subTab === 'duas' ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {filteredDuas.map(dua => (
            <div key={dua.id} className="bg-slate-900/80 border border-slate-800 rounded-3xl p-6 shadow-xl flex flex-col justify-between space-y-6">
              <div className="space-y-4">
                <div className="flex items-start justify-between">
                  <div>
                    <span className="text-xs px-2.5 py-0.5 rounded-full bg-emerald-950/60 text-emerald-300 border border-emerald-900/40 font-medium">
                      {dua.category}
                    </span>
                    <h3 className="text-lg font-bold text-white font-serif mt-2">{dua.title}</h3>
                  </div>
                  <button
                    onClick={() => handleSaveDua(dua.title, dua.translation, dua.reference)}
                    className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 transition"
                    title="Save to Journal"
                  >
                    {savedId === dua.title ? <Check className="w-4 h-4 text-emerald-400" /> : <Bookmark className="w-4 h-4 text-emerald-400" />}
                  </button>
                </div>

                <div className="bg-slate-950/60 p-4 rounded-2xl border border-emerald-900/30 text-right">
                  <p className="text-xl font-serif text-emerald-200 leading-loose" dir="rtl">
                    {dua.arabic}
                  </p>
                </div>

                <div className="space-y-1">
                  <p className="text-xs text-slate-400 italic">{dua.transliteration}</p>
                  <p className="text-slate-200 text-sm font-medium">"{dua.translation}"</p>
                </div>
              </div>

              <div className="pt-4 border-t border-slate-800 text-xs text-slate-500 flex items-center justify-between">
                <span>Source: {dua.reference}</span>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {filteredHadiths.map(h => (
            <div key={h.id} className="bg-slate-900/80 border border-slate-800 rounded-3xl p-6 shadow-xl flex flex-col justify-between space-y-6">
              <div className="space-y-4">
                <div className="flex items-start justify-between">
                  <span className="text-xs px-2.5 py-0.5 rounded-full bg-emerald-950/60 text-emerald-300 border border-emerald-900/40 font-semibold">
                    Hadith #{h.number}
                  </span>
                  <span className="text-xs text-slate-400">Narrated by {h.narrator}</span>
                </div>

                <div className="bg-slate-950/60 p-4 rounded-2xl border border-emerald-900/30 text-right">
                  <p className="text-xl font-serif text-emerald-200 leading-loose" dir="rtl">
                    {h.arabic}
                  </p>
                </div>

                <div className="space-y-2">
                  <p className="text-slate-200 text-sm font-medium">"{h.english}"</p>
                  <p className="text-slate-400 text-xs bg-slate-950/40 p-3 rounded-xl border border-slate-800">
                    <strong className="text-emerald-400 block mb-1">Explanation & Lesson:</strong>
                    {h.explanation}
                  </p>
                </div>
              </div>

              <div className="pt-4 border-t border-slate-800 text-xs text-slate-500">
                <span>{h.source}</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
