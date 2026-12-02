import { createContext } from 'react';

export const TaskPreviewTabContext = createContext<{
  taskId: string;
  initialFile: string;
  initialSlide: number | null;
  close(): void;
} | null>(null);
