import type { Task } from '@/lib/whiteboard-api';

export const colors = {
  yellow: ['#fff8cf', '#fff0a8', '#ffe182'],
  green: ['#ecf7dc', '#ddecbe', '#c5df9b'],
  blue: ['#e9f5ff', '#d5eaff', '#b9daf8'],
  pink: ['#fff0f4', '#ffdce6', '#f8bccd'],
  purple: ['#f5efff', '#eadefa', '#d9c8f4'],
  grey: ['#f5f5f0', '#e7e9e1', '#d7ddd4'],
};
export const priorities = ['No priority', 'Low', 'Medium', 'High'];

export function paperColor(value: string) {
  const [color, shade] = value.split('-');
  return colors[color as keyof typeof colors]?.[Number(shade) - 1] ?? colors.yellow[0];
}

export function orderedTasks(tasks: Task[]) {
  const roots = tasks.filter(({ parent }) => parent === null);
  const family = (task: Task) => [task, ...tasks.filter((item) => item.parent === task.id && !item.done)];
  return [
    ...roots.filter(({ done }) => !done).flatMap(family),
    ...tasks.filter(({ parent, done }) => parent !== null && !done && !roots.some((root) => root.id === parent && !root.done)),
    ...roots.filter(({ done }) => done),
    ...tasks.filter(({ parent, done }) => parent !== null && done),
  ];
}

export function toggleTask(tasks: Task[], id: string) {
  const task = tasks.find((item) => item.id === id);
  if (!task) return tasks;
  const done = !task.done;
  return tasks.map((item) => {
    if (item.id === id || (!task.parent && item.parent === id)) return { ...item, done };
    if (!done && item.id === task.parent) return { ...item, done: false };
    return item;
  });
}

const indiaDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});
export function indiaClock(date: Date) {
  return indiaDate.format(date).replace(' ', 'T');
}
