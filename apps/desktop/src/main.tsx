import { createRoot } from 'react-dom/client';
import '@workbench/ui/styles.css';
import './styles/app.css';
import App from './App';
import { registerAgentBridge } from './core/agentBridge';

registerAgentBridge();

const container = document.getElementById('root');
if (!container) throw new Error('未找到根节点 #root');

createRoot(container).render(<App />);
