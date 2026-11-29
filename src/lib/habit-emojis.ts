type HabitEmoji = { emoji: string; label: string };

const suggestions: { namePattern: RegExp; choices: HabitEmoji[] }[] = [
  { namePattern: /\b(read\w*|books?|novels?)\b/i, choices: [
    { emoji: '📖', label: 'Open book' }, { emoji: '📚', label: 'Books' }, { emoji: '🔖', label: 'Bookmark' },
  ] },
  { namePattern: /\b(water|hydrat\w*)\b/i, choices: [
    { emoji: '💧', label: 'Droplet' }, { emoji: '🚰', label: 'Drinking water' }, { emoji: '🥤', label: 'Drink' },
  ] },
  { namePattern: /\b(medicin\w*|meds|tablet\w*|pill\w*|vitamin\w*)\b/i, choices: [
    { emoji: '💊', label: 'Pill' }, { emoji: '🩺', label: 'Stethoscope' }, { emoji: '⏰', label: 'Alarm clock' },
  ] },
  { namePattern: /\b(run\w*|jog\w*|walk\w*|steps?|hike|hiking)\b/i, choices: [
    { emoji: '🏃', label: 'Running' }, { emoji: '👟', label: 'Running shoe' }, { emoji: '👣', label: 'Footprints' },
  ] },
  { namePattern: /\b(lift\w*|gym|work\s?out\w*|strength|exercis\w*|push[- ]?ups?)\b/i, choices: [
    { emoji: '🏋️', label: 'Weight lifting' }, { emoji: '💪', label: 'Flexed arm' }, { emoji: '⚡', label: 'Lightning' },
  ] },
  { namePattern: /\b(cycl\w*|bik\w*)\b/i, choices: [
    { emoji: '🚴', label: 'Cycling' }, { emoji: '🚲', label: 'Bicycle' }, { emoji: '🛣️', label: 'Road' },
  ] },
  { namePattern: /\b(meditat\w*|yoga|brea(?:th|the)\w*|stretch\w*)\b/i, choices: [
    { emoji: '🧘', label: 'Meditation' }, { emoji: '🌿', label: 'Herb' }, { emoji: '🪷', label: 'Lotus' },
  ] },
  { namePattern: /\b(sleep\w*|bed\w*|wake|rest\w*|nap)\b/i, choices: [
    { emoji: '😴', label: 'Sleep' }, { emoji: '🌙', label: 'Moon' }, { emoji: '⏰', label: 'Alarm clock' },
  ] },
  { namePattern: /\b(stud\w*|learn\w*|revis\w*|homework|course\w*)\b/i, choices: [
    { emoji: '📝', label: 'Memo' }, { emoji: '🎓', label: 'Graduation cap' }, { emoji: '📚', label: 'Books' },
  ] },
  { namePattern: /\b(journal\w*|writ\w*|gratitude|notes?)\b/i, choices: [
    { emoji: '📓', label: 'Notebook' }, { emoji: '✍️', label: 'Writing' }, { emoji: '📝', label: 'Memo' },
  ] },
  { namePattern: /\b(cook\w*|eat\w*|meal\w*|vegetable\w*|food|fruit\w*)\b/i, choices: [
    { emoji: '🥗', label: 'Salad' }, { emoji: '🍎', label: 'Apple' }, { emoji: '🍳', label: 'Cooking' },
  ] },
  { namePattern: /\b(sav\w*|budget\w*|mone\w*|spend\w*)\b/i, choices: [
    { emoji: '💰', label: 'Money bag' }, { emoji: '🪙', label: 'Coin' }, { emoji: '📊', label: 'Chart' },
  ] },
  { namePattern: /\b(screen\w*|phon\w*|social media|scroll\w*)\b/i, choices: [
    { emoji: '📵', label: 'No mobile phones' }, { emoji: '⏳', label: 'Hourglass' }, { emoji: '📱', label: 'Phone' },
  ] },
];

const defaultChoices: HabitEmoji[] = [
  { emoji: '🌱', label: 'Seedling' }, { emoji: '🎯', label: 'Target' }, { emoji: '⭐', label: 'Star' },
];

export function suggestHabitEmojis(name: string) {
  return suggestions.find(({ namePattern }) => namePattern.test(name))?.choices ?? defaultChoices;
}
