import { createContext } from 'react';
import type { CommunityDesignModel } from '@open-design/contracts';

export const CommunityModelContext = createContext<CommunityDesignModel>({});
