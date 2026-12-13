export type ActiveTab = 'quran' | 'journal' | 'arabic' | 'tasbih' | 'duas' | 'ai';

export interface JournalEntry {
  id: string;
  title: string;
  content: string;
  surahRef?: string;
  ayatRef?: string;
  mood: 'grateful' | 'peaceful' | 'seeking' | 'inspired' | 'reflective';
  tags: string[];
  createdAt: string;
  aiReflection?: string;
}

export interface TasbihPreset {
  id: string;
  arabic: string;
  transliteration: string;
  translation: string;
  target: number;
}

export interface DuaItem {
  id: string;
  category: 'Morning & Evening' | 'Prayer' | 'Forgiveness' | 'Protection' | 'Daily Life';
  title: string;
  arabic: string;
  transliteration: string;
  translation: string;
  reference: string;
}

export interface HadithItem {
  id: number;
  number: number;
  arabic: string;
  english: string;
  narrator: string;
  source: string;
  explanation: string;
}

export interface ArabicLetter {
  letter: string;
  name: string;
  translit: string;
  transliteration?: string;
  makhraj: string; // Articulation point
  isolated: string;
  initial: string;
  medial: string;
  final: string;
  audioExample: string;
}
