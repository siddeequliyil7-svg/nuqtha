import React, { useState } from 'react';
import { JournalEntry } from '../types';
import { PenTool, Plus, Sparkles, Tag, Calendar, Smile, Trash2, Search, BookOpen, Loader2 } from 'lucide-react';

interface JournalTabProps {
  entries: JournalEntry[];
  onAddEntry: (entry: JournalEntry) => void;
  onDeleteEntry: (id: string) => void;
}

export const JournalTab: React.FC<JournalTabProps> = ({ entries, onAddEntry, onDeleteEntry }) => {
  const [isCreating, setIsCreating] = useState<boolean>(false);
  const [title, setTitle] = useState<string>('');
  const [content, setContent] = useState<string>('');
  const [surahRef, setSurahRef] = useState<string>('');
  const [ayatRef, setAyatRef] = useState<string>('');
  const [mood, setMood] = useState<JournalEntry['mood']>('grateful');
  const [tagInput, setTagInput] = useState<string>('');
  const [tags, setTags] = useState<string[]>(['Reflection', 'Gratitude']);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [aiGenerating, setAiGenerating] = useState<boolean>(false);

  const handleAddTag = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && tagInput.trim()) {
      e.preventDefault();
      if (!tags.includes(tagInput.trim())) {
        setTags([...tags, tagInput.trim()]);
      }
      setTagInput('');
    }
  };

  const removeTag = (tagToRemove: string) => {
    setTags(tags.filter(t => t !== tagToRemove));
  };

  const handleAiExpand = async () => {
    if (!content.trim()) return;
    setAiGenerating(true);
    try {
      const prompt = `Based on this personal spiritual reflection note: "${content}", provide a deeper Islamic perspective, encouragement, and a concise dua or closing thought.`;
      const res = await fetch('/api/ai/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, systemInstruction: 'You are a warm, wise spiritual mentor helping deepen Islamic reflection.' })
      });
      const data = await res.json();
      if (data.text) {
        setContent(prev => prev + '\n\n[Nuqtha AI Reflection]:\n' + data.text);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setAiGenerating(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !content.trim()) return;

    const newEntry: JournalEntry = {
      id: Date.now().toString(),
      title,
      content,
      surahRef: surahRef || undefined,
      ayatRef: ayatRef || undefined,
      mood,
      tags,
      createdAt: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    };

    onAddEntry(newEntry);
    setTitle('');
    setContent('');
    setSurahRef('');
    setAyatRef('');
    setIsCreating(false);
  };

  const filteredEntries = entries.filter(e => 
    e.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
    e.content.toLowerCase().includes(searchQuery.toLowerCase()) ||
    e.tags.some(t => t.toLowerCase().includes(searchQuery.toLowerCase()))
  );

  const moodColors = {
    grateful: 'bg-amber-500/20 text-amber-300 border-amber-500/30',
    peaceful: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
    seeking: 'bg-blue-500/20 text-blue-300 border-blue-500/30',
    inspired: 'bg-purple-500/20 text-purple-300 border-purple-500/30',
    reflective: 'bg-teal-500/20 text-teal-300 border-teal-500/30',
  };

  return (
    <div className="space-y-8 pb-12">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 bg-slate-900/80 border border-slate-800 rounded-3xl p-6 sm:p-8">
        <div>
          <span className="text-xs font-semibold text-emerald-400 uppercase tracking-wider flex items-center space-x-1.5 mb-2">
            <PenTool className="w-3.5 h-3.5" />
            <span>Spiritual Journal & Tadabbur</span>
          </span>
          <h2 className="text-2xl font-bold text-white font-serif">Record Your Heart's Journey</h2>
          <p className="text-slate-400 text-sm mt-1">Capture personal reflections, ayat notes, gratitude, and supplications.</p>
        </div>
        <button
          onClick={() => setIsCreating(!isCreating)}
          className="flex items-center space-x-2 px-5 py-3 rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-700 hover:from-emerald-500 hover:to-teal-600 text-white font-semibold text-sm shadow-lg shadow-emerald-900/30 transition self-start sm:self-auto"
        >
          <Plus className="w-4 h-4" />
          <span>{isCreating ? 'Cancel' : 'New Reflection'}</span>
        </button>
      </div>

      {/* Creation Modal / Form */}
      {isCreating && (
        <form onSubmit={handleSubmit} className="bg-slate-900 border border-emerald-900/50 rounded-3xl p-6 sm:p-8 shadow-2xl space-y-6">
          <h3 className="text-lg font-bold text-white font-serif border-b border-slate-800 pb-3">New Journal Reflection</h3>
          
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">Title</label>
              <input
                type="text"
                value={title}
                onChange={e => setTitle(e.target.value)}
                placeholder="e.g. Reflections on Patience (Sabr)"
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2.5 text-white text-sm focus:outline-none focus:border-emerald-500"
                required
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">Surah (Optional)</label>
                <input
                  type="text"
                  value={surahRef}
                  onChange={e => setSurahRef(e.target.value)}
                  placeholder="e.g. Al-Baqarah"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-white text-sm focus:outline-none focus:border-emerald-500"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">Ayat Ref</label>
                <input
                  type="text"
                  value={ayatRef}
                  onChange={e => setAyatRef(e.target.value)}
                  placeholder="e.g. 2:286"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-white text-sm focus:outline-none focus:border-emerald-500"
                />
              </div>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider">Reflection Content</label>
              <button
                type="button"
                onClick={handleAiExpand}
                disabled={aiGenerating || !content.trim()}
                className="flex items-center space-x-1.5 text-xs text-emerald-400 hover:text-emerald-300 disabled:opacity-50"
              >
                {aiGenerating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                <span>Deepen with AI</span>
              </button>
            </div>
            <textarea
              value={content}
              onChange={e => setContent(e.target.value)}
              rows={5}
              placeholder="Write your thoughts, prayers, or lessons learned..."
              className="w-full bg-slate-950 border border-slate-800 rounded-2xl p-4 text-white text-sm focus:outline-none focus:border-emerald-500 leading-relaxed"
              required
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
            <div>
              <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">Spiritual State</label>
              <select
                value={mood}
                onChange={e => setMood(e.target.value as any)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2.5 text-white text-sm focus:outline-none focus:border-emerald-500"
              >
                <option value="grateful">Grateful (Shukr)</option>
                <option value="peaceful">Peaceful (Sakinah)</option>
                <option value="seeking">Seeking Guidance</option>
                <option value="inspired">Inspired</option>
                <option value="reflective">Reflective (Tadabbur)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">Tags (Press Enter)</label>
              <input
                type="text"
                value={tagInput}
                onChange={e => setTagInput(e.target.value)}
                onKeyDown={handleAddTag}
                placeholder="Add tag and press Enter"
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2.5 text-white text-sm focus:outline-none focus:border-emerald-500"
              />
              <div className="flex flex-wrap gap-1.5 mt-2">
                {tags.map((tag, idx) => (
                  <span key={idx} className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg bg-emerald-950/60 text-emerald-300 text-xs border border-emerald-800/40">
                    <span>#{tag}</span>
                    <button type="button" onClick={() => removeTag(tag)} className="hover:text-red-400 ml-1">×</button>
                  </span>
                ))}
              </div>
            </div>
          </div>

          <div className="flex justify-end space-x-3 pt-4 border-t border-slate-800">
            <button
              type="button"
              onClick={() => setIsCreating(false)}
              className="px-5 py-2.5 rounded-xl bg-slate-800 text-slate-300 text-sm font-medium hover:bg-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold shadow-md"
            >
              Save Entry
            </button>
          </div>
        </form>
      )}

      {/* Search and Filter */}
      <div className="flex items-center justify-between gap-4">
        <div className="relative flex-1 max-w-md">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
          <input
            type="text"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder="Search journal entries or tags..."
            className="w-full bg-slate-900 border border-slate-800 rounded-xl pl-10 pr-4 py-2.5 text-white text-sm focus:outline-none focus:border-emerald-500"
          />
        </div>
        <div className="text-xs text-slate-400">
          Showing {filteredEntries.length} of {entries.length} reflections
        </div>
      </div>

      {/* Entries Grid */}
      {filteredEntries.length === 0 ? (
        <div className="text-center py-16 bg-slate-900/40 border border-slate-800 rounded-3xl">
          <PenTool className="w-12 h-12 text-slate-600 mx-auto mb-3" />
          <h4 className="text-white font-medium">No journal entries found</h4>
          <p className="text-slate-400 text-sm mt-1">Start writing your spiritual reflections above.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {filteredEntries.map(entry => (
            <div key={entry.id} className="bg-slate-900/80 border border-slate-800 hover:border-slate-700 rounded-3xl p-6 shadow-xl flex flex-col justify-between transition group">
              <div className="space-y-4">
                <div className="flex items-start justify-between">
                  <div>
                    <div className="flex items-center space-x-2 mb-1.5">
                      <span className={`text-xs px-2.5 py-0.5 rounded-full border font-medium uppercase tracking-wider ${moodColors[entry.mood] || 'bg-slate-800 text-slate-300'}`}>
                        {entry.mood}
                      </span>
                      {entry.surahRef && (
                        <span className="text-xs text-emerald-400 flex items-center space-x-1 bg-emerald-950/40 px-2 py-0.5 rounded-md border border-emerald-900/30">
                          <BookOpen className="w-3 h-3" />
                          <span>{entry.surahRef} {entry.ayatRef && `(${entry.ayatRef})`}</span>
                        </span>
                      )}
                    </div>
                    <h3 className="text-lg font-bold text-white font-serif">{entry.title}</h3>
                  </div>
                  <button
                    onClick={() => onDeleteEntry(entry.id)}
                    className="text-slate-500 hover:text-red-400 p-1 opacity-0 group-hover:opacity-100 transition"
                    title="Delete Entry"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>

                <p className="text-slate-300 text-sm leading-relaxed whitespace-pre-line">
                  {entry.content}
                </p>
              </div>

              <div className="pt-4 mt-6 border-t border-slate-800/80 flex items-center justify-between text-xs text-slate-400">
                <div className="flex flex-wrap gap-1">
                  {entry.tags.map((t, i) => (
                    <span key={i} className="text-emerald-400/80">#{t}</span>
                  ))}
                </div>
                <div className="flex items-center space-x-1">
                  <Calendar className="w-3.5 h-3.5 text-slate-500" />
                  <span>{entry.createdAt}</span>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
