import { ArabicLetter, DuaItem, HadithItem, TasbihPreset } from '../types';

export const TASBIH_PRESETS: TasbihPreset[] = [
  { id: '1', arabic: 'سُبْحَانَ ٱللَّهِ', transliteration: 'Subhanallah', translation: 'Glory be to Allah', target: 33 },
  { id: '2', arabic: 'ٱلْحَمْدُ لِلَّهِ', transliteration: 'Alhamdulillah', translation: 'Praise be to Allah', target: 33 },
  { id: '3', arabic: 'ٱللَّهُ أَكْبَرُ', transliteration: 'Allahu Akbar', translation: 'Allah is the Greatest', target: 34 },
  { id: '4', arabic: 'أَسْتَغْفِرُ ٱللَّهَ', transliteration: 'Astaghfirullah', translation: 'I seek forgiveness from Allah', target: 100 },
  { id: '5', arabic: 'لَا إِلَهَ إِلَّا ٱللَّهُ', transliteration: 'La ilaha illallah', translation: 'There is no deity except Allah', target: 100 },
  { id: '6', arabic: 'لَا حَوْلَ وَلَا قُوَّةَ إِلَّا بِٱللَّهِ', transliteration: 'La hawla wala quwwata illa billah', translation: 'There is no might nor power except with Allah', target: 100 },
];

export const ARABIC_LETTERS: ArabicLetter[] = [
  { letter: 'ء', name: 'Hamza', transliteration: 'ʾ', translit: 'ʾ', makhraj: 'Throat (Glottis)', isolated: 'ء', initial: 'ءـ', medial: 'ـءـ', final: 'ـء', audioExample: 'Glottal stop' },
  { letter: 'ب', name: 'Ba', translit: 'B', makhraj: 'Both Lips', isolated: 'ب', initial: 'بـ', medial: 'ـبـ', final: 'ـب', audioExample: 'B as in ball' },
  { letter: 'ت', name: 'Ta', translit: 'T', makhraj: 'Tip of Tongue & Upper Teeth', isolated: 'ت', initial: 'تـ', medial: 'ـتـ', final: 'ـت', audioExample: 'T as in tent' },
  { letter: 'ث', name: 'Tha', translit: 'Th', makhraj: 'Tip of Tongue & Edge of Upper Teeth', isolated: 'ث', initial: 'ثـ', medial: 'ـثـ', final: 'ـث', audioExample: 'Th as in think' },
  { letter: 'ج', name: 'Jeem', translit: 'J', makhraj: 'Center of Tongue & Roof of Mouth', isolated: 'ج', initial: 'جـ', medial: 'ـجـ', final: 'ـج', audioExample: 'J as in jam' },
  { letter: 'ح', name: 'Haa', translit: 'Ḥ', makhraj: 'Middle of Throat', isolated: 'ح', initial: 'حـ', medial: 'ـحـ', final: 'ـح', audioExample: 'Deep breath H' },
  { letter: 'خ', name: 'Khaa', translit: 'Kh', makhraj: 'Top of Throat', isolated: 'خ', initial: 'خـ', medial: 'ـخـ', final: 'ـخ', audioExample: 'Kh as in Bach' },
  { letter: 'د', name: 'Dal', translit: 'D', makhraj: 'Tip of Tongue & Upper Gum', isolated: 'د', initial: 'د', medial: 'ـد', final: 'ـد', audioExample: 'D as in door' },
  { letter: 'ذ', name: 'Dhal', translit: 'Dh', makhraj: 'Tip of Tongue & Edge of Upper Teeth', isolated: 'ذ', initial: 'ذ', medial: 'ـذ', final: 'ـذ', audioExample: 'Th as in this' },
  { letter: 'ر', name: 'Ra', translit: 'R', makhraj: 'Tip of Tongue & Gum', isolated: 'ر', initial: 'ر', medial: 'ـر', final: 'ـر', audioExample: 'Rolled R' },
  { letter: 'ز', name: 'Zay', translit: 'Z', makhraj: 'Tip of Tongue & Lower/Upper Teeth', isolated: 'ز', initial: 'ز', medial: 'ـز', final: 'ـز', audioExample: 'Z as in zoo' },
  { letter: 'س', name: 'Seen', translit: 'S', makhraj: 'Tip of Tongue & Edge of Lower Teeth', isolated: 'س', initial: 'سـ', medial: 'ـسـ', final: 'ـس', audioExample: 'S as in sun' },
  { letter: 'ش', name: 'Sheen', translit: 'Sh', makhraj: 'Center of Tongue & Roof', isolated: 'ش', initial: 'شـ', medial: 'ـشـ', final: 'ـش', audioExample: 'Sh as in shoe' },
  { letter: 'ص', name: 'Sad', translit: 'Ṣ', makhraj: 'Tip of Tongue & Lower Teeth (Emphatic S)', isolated: 'ص', initial: 'صـ', medial: 'ـصـ', final: 'ـص', audioExample: 'Emphatic S' },
  { letter: 'ض', name: 'Dad', translit: 'Ḍ', makhraj: 'Side of Tongue & Molars', isolated: 'ض', initial: 'ضـ', medial: 'ـضـ', final: 'ـض', audioExample: 'Emphatic D' },
  { letter: 'ط', name: 'Ta', translit: 'Ṭ', makhraj: 'Tip of Tongue & Upper Gum (Emphatic T)', isolated: 'ط', initial: 'طـ', medial: 'ـطـ', final: 'ـط', audioExample: 'Emphatic T' },
  { letter: 'ظ', name: 'Dha', translit: 'Ẓ', makhraj: 'Tip of Tongue & Edge of Upper Teeth (Emphatic Th)', isolated: 'ظ', initial: 'ظـ', medial: 'ـظـ', final: 'ـظ', audioExample: 'Emphatic Th' },
  { letter: 'ع', name: 'Ain', translit: 'ʿ', makhraj: 'Middle of Throat', isolated: 'ع', initial: 'عـ', medial: 'ـعـ', final: 'ـع', audioExample: 'Constricted throat voice' },
  { letter: 'غ', name: 'Ghain', translit: 'Gh', makhraj: 'Top of Throat', isolated: 'غ', initial: 'غـ', medial: 'ـغـ', final: 'ـغ', audioExample: 'French R' },
  { letter: 'ف', name: 'Fa', translit: 'F', makhraj: 'Inside of Lower Lip & Upper Teeth', isolated: 'ف', initial: 'فـ', medial: 'ـفـ', final: 'ـف', audioExample: 'F as in fish' },
  { letter: 'ق', name: 'Qaf', translit: 'Q', makhraj: 'Back of Tongue & Soft Palate', isolated: 'ق', initial: 'قـ', medial: 'ـقـ', final: 'ـق', audioExample: 'Deep K' },
  { letter: 'ك', name: 'Kaf', translit: 'K', makhraj: 'Back of Tongue & Hard Palate', isolated: 'ك', initial: 'كـ', medial: 'ـكـ', final: 'ـك', audioExample: 'K as in key' },
  { letter: 'ل', name: 'Lam', translit: 'L', makhraj: 'Sides of Tongue to Gum', isolated: 'ل', initial: 'لـ', medial: 'ـلـ', final: 'ـل', audioExample: 'L as in lamp' },
  { letter: 'م', name: 'Meem', translit: 'M', makhraj: 'Both Lips', isolated: 'م', initial: 'مـ', medial: 'ـمـ', final: 'ـم', audioExample: 'M as in moon' },
  { letter: 'ن', name: 'Noon', translit: 'N', makhraj: 'Tip of Tongue & Gum', isolated: 'ن', initial: 'نـ', medial: 'ـنـ', final: 'ـن', audioExample: 'N as in nest' },
  { letter: 'ه', name: 'Ha', translit: 'H', makhraj: 'Deepest Part of Throat', isolated: 'ه', initial: 'هـ', medial: 'ـهـ', final: 'ـه', audioExample: 'H as in hat' },
  { letter: 'و', name: 'Waw', translit: 'W', makhraj: 'Both Lips Rounded', isolated: 'و', initial: 'و', medial: 'ـو', final: 'ـو', audioExample: 'W as in water' },
  { letter: 'ي', name: 'Ya', translit: 'Y', makhraj: 'Center of Tongue & Roof', isolated: 'ي', initial: 'يـ', medial: 'ـيـ', final: 'ي', audioExample: 'Y as in yes' },
];

export const SAMPLE_DUAS: DuaItem[] = [
  {
    id: '1',
    category: 'Morning & Evening',
    title: 'For Protection in the Morning & Evening',
    arabic: 'بِسْمِ ٱللَّهِ ٱلَّذِي لَا يَضُرِّ معَ ٱسْمِهِ شَيْءٌ فِي ٱلْأَرْضِ وَلَا فِي ٱلسَّمَاءِ وَهُوَ ٱلسَّمِيعُ ٱلْعَلِيمُ',
    transliteration: 'Bismill-hil-ladhi la yadurru maasmihi shay-un fil-ardi wala fis-sama-i wa huwas-samee-ul-aleem.',
    translation: 'In the Name of Allah, with Whose Name nothing can cause harm on earth or in heaven, and He is the All-Hearing, the All-Knowing.',
    reference: 'Abu Dawud & Tirmidhi (3 times morning & evening)'
  },
  {
    id: '2',
    category: 'Prayer',
    title: 'Seeking Guidance & Ease (Rabbana)',
    arabic: 'رَبَّنَا آتِنَا مِنْ لَدُنْكَ رَحْمَةً وَهَيِّئْ لَنَا مِنْ أَمْرِنَا رَشَدًا',
    transliteration: 'Rabbana atina min ladunka rahmatan wa hayyi lana min amrina rashada.',
    translation: 'Our Lord, grant us from Yourself mercy and prepare for us from our affair right guidance.',
    reference: 'Surah Al-Kahf (18:10)'
  },
  {
    id: '3',
    category: 'Forgiveness',
    title: 'Master of Forgiveness (Sayyidul Istighfar)',
    arabic: 'اللَّهُمَّ أَنْتَ رَبِّي لَا إِلَهَ إِلَّا أَنْتَ، خَلَقْتَنِي وَأَنَا عَبْدُكَ...',
    transliteration: 'Allahumma anta rabbi la ilaha illa anta, khalaqtani wa ana abduka...',
    translation: 'O Allah, You are my Lord, there is no deity except You. You created me and I am Your servant...',
    reference: 'Sahih Al-Bukhari'
  },
  {
    id: '4',
    category: 'Daily Life',
    title: 'When Facing Anxiety or Sorrow',
    arabic: 'لَا إِلَهَ إِلَّا أَنْتَ سُبْحَانَكَ إِنِّي كُنْتُ مِنَ الظَّالِمِينَ',
    transliteration: 'La ilaha illa anta subhanaka inni kuntu minaz-zalimin.',
    translation: 'There is no deity except You; exalted are You. Indeed, I have been of the wrongdoers.',
    reference: 'Surah Al-Anbiya (21:87)'
  },
  {
    id: '5',
    category: 'Protection',
    title: 'Seeking Refuge from Hardships',
    arabic: 'اللَّهُمَّ إِنِّي أَعُوذُ بِكَ مِنَ الْهَمِّ وَالْحَزَنِ، وَالْعَجْزِ وَالْكَسَلِ...',
    transliteration: 'Allahumma inni audhu bika minal-hammi wal-hazan, wal-ajzi wal-kasal...',
    translation: 'O Allah, I seek refuge in You from grief and sadness, from weakness and laziness, from cowardice and miserliness...',
    reference: 'Sahih Al-Bukhari'
  }
];

export const SAMPLE_HADITHS: HadithItem[] = [
  {
    id: 1,
    number: 1,
    arabic: 'إِنَّمَا الأَعْمَالُ بِالنِّيَّاتِ، وَإِنَّمَا لِكُلِّ امْرِئٍ ما نَوَى',
    english: 'Actions are but by intentions, and every man shall have but that which he intended.',
    narrator: 'Umar ibn al-Khattab (RA)',
    source: 'Sahih Al-Bukhari & Sahih Muslim',
    explanation: 'This foundational Hadith establishes that the spiritual worth and validity of any action depend entirely upon the sincerity of the intention behind it.'
  },
  {
    id: 2,
    number: 2,
    arabic: 'الدِّينُ النَّصِيحَةُ',
    english: 'Religion is sincerity (nasihah).',
    narrator: 'Tamim ad-Dari (RA)',
    source: 'Sahih Muslim',
    explanation: 'Sincerity towards Allah, His Book, His Messenger, the leaders of the Muslims, and the common folk encapsulates the core ethics of Islam.'
  },
  {
    id: 3,
    number: 9,
    arabic: 'مَا نَهَيْتُكُمْ عَنْهُ فَاجْتَنِبوهُ، وَمَا أَمَرْتُكُمْ بِهِ فَأْتُوا مِنْهُ مَا اسْتَطَعْتُمْ',
    english: 'What I have forbidden you, avoid; and what I have ordered you [to do], do as much of it as you can.',
    narrator: 'Abu Hurairah (RA)',
    source: 'Sahih Al-Bukhari & Sahih Muslim',
    explanation: 'Emphasizes strict avoidance of prohibitions, while fulfilling commandments to the best of individual capacity and ease.'
  }
];

export const SAMPLE_QURAN_VERSES = [
  {
    surahNumber: 2,
    surahName: 'Al-Baqarah',
    ayatNumber: 286,
    arabic: 'لَا يُكَلِّفُ اللَّهُ نَفْسًا إِلَّا وُسْعَهَا ۚ لَهَا مَا كَسَبَتْ وَعَلَيْهَا مَا اكْتَسَبَتْ',
    transliteration: 'La yukallifullahu nafsan illa wusha laha ma kasabat wa alayha ma iktasabat',
    translation: 'Allah does not charge a soul except [with that within] its capacity. It will have [the consequence of] what [good] it has gained, and it will bear [the consequence of] what [evil] it has earned.',
    tafseer: 'A magnificent verse comforting the believer that no burden or test is ever greater than one\'s capacity.'
  },
  {
    surahNumber: 94,
    surahName: 'Ash-Sharh',
    ayatNumber: 5,
    arabic: 'فَإِنَّ مَعَ الْعُسْرِ يُسْرًا • إِنَّ مَعَ الْعُسْرِ يُسْرًا',
    transliteration: 'Fa-inna ma-al-usri yusra. Inna ma-al-usri yusra.',
    translation: 'For indeed, with hardship [will be] ease. Indeed, with hardship [will be] ease.',
    tafseer: 'The repetition emphasizes that relief and ease accompany every single hardship.'
  },
  {
    surahNumber: 13,
    surahName: 'Ar-Ra\'d',
    ayatNumber: 28,
    arabic: 'الَّذِينَ آمَنُوا وَتَطْمَئِنُّ قُلُوبُهُه بِذِكْرِ اللَّهِ ۗ أَلَا بِذِكْرِ اللَّهِ تَطْمَئِنُّ الْقُلُوبُ',
    transliteration: 'Alladhina amanu wa tatmainnu qulubuhum bidhikril-lah. Ala bidhikril-lahi tatmainnul-qulub.',
    translation: 'Those who have believed and whose hearts find satisfaction in the remembrance of Allah. Unquestionably, by the remembrance of Allah hearts are satisfied.',
    tafseer: 'True inner peace and tranquility are only attained through the remembrance and closeness of Allah.'
  }
];
