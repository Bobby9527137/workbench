import { createContext, useContext } from 'react';

/** 宿主注入的“随机实例”入口；PageHeader 会自动把按钮放在操作区。 */
export interface ExampleAction {
  onClick: () => void;
  disabled?: boolean;
  title?: string;
}

const ExampleActionContext = createContext<ExampleAction | null>(null);

export const ExampleActionProvider = ExampleActionContext.Provider;

export function useExampleAction(): ExampleAction | null {
  return useContext(ExampleActionContext);
}
