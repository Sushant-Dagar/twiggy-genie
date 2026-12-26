import { createRoot } from 'react-dom/client';
import { App } from './App';
import { Group } from './Group';
import './styles.css';

const group = new URLSearchParams(location.search).get('group');
createRoot(document.getElementById('root')!).render(group ? <Group token={group} /> : <App />);
