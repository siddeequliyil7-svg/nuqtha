import React from 'react';
import { ActiveTab } from '../types';
import { BookOpen, PenTool, Sparkles, CircleDot, HeartHandshake, Bot, Moon, Volume2 } from 'lucide-react';

interface NavbarProps {
  activeTab: ActiveTab;
  setActiveTab: (tab: ActiveTab) => void;
}

export const Navbar: React.FC<NavbarProps> = ({ activeTab, setActiveTab }) => {
  const tabs = [
    { id: 'quran' as ActiveTab, label: 'Quran & Reflections', icon: BookOpen },
    { id: 'journal' as ActiveTab, label: 'Spiritual Journal', icon: PenTool },
    { id: 'arabic' as ActiveTab, label: 'Arabic & Calligraphy', icon: Sparkles },
    { id: 'tasbih' as ActiveTab, label: 'Tasbih & Dhikr', icon: CircleDot },
    { id: 'duas' as ActiveTab, label: 'Duas & Hadith', icon: HeartHandshake },
    { id: 'ai' as ActiveTab, label: 'Nuqtha AI', icon: Bot },
  ];

  return (
    <header className="bg-slate-900/80 backdrop-blur-md border-b border-emerald-900/30 sticky top-0 z-50">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-20">
          {/* Logo & Title */}
          <div className="flex items-center space-x-3">
            <div className="w-11 h-11 rounded-xl bg-gradient-to-br from-emerald-500 to-teal-700 flex items-center justify-center shadow-lg shadow-emerald-900/40 border border-emerald-400/30">
              <span className="text-emerald-100 font-bold text-2xl font-serif">ن</span>
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h1 className="text-xl font-bold text-white tracking-wide font-serif">Nuqtha</h1>
                <span className="text-xs px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-medium">
                  نُقْطَة
                </span>
              </div>
              <p className="text-xs text-slate-400 hidden sm:block">Islamic Learning & Spiritual Companion</p>
            </div>
          </div>

          {/* Quick info / Hijri date simulation */}
          <div className="hidden lg:flex items-center space-x-4 bg-slate-800/60 px-4 py-2 rounded-xl border border-slate-700/50 text-xs text-slate-300">
            <div className="flex items-center space-x-1.5 text-emerald-400">
              <Moon className="w-4 h-4" />
              <span className="font-medium">1447 AH • Jumada Al-Akhirah</span>
            </div>
            <span className="text-slate-600">|</span>
            <span className="text-slate-400">"And remember your Lord much"</span>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="flex space-x-1 overflow-x-auto pb-3 pt-1 scrollbar-none">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`flex items-center space-x-2 px-4 py-2.5 rounded-xl text-sm font-medium whitespace-nowrap transition-all duration-200 ${
                  isActive
                    ? 'bg-gradient-to-r from-emerald-600 to-teal-700 text-white shadow-md shadow-emerald-900/30 border border-emerald-500/30'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
                }`}
              >
                <Icon className={`w-4 h-4 ${isActive ? 'text-emerald-200' : 'text-slate-400'}`} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    </header>
  );
};
