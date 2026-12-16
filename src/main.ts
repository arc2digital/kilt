import { mount } from 'svelte'
import './reset.css'
import './kilt.css'
import App from './App.svelte'

const app = mount(App, {
  target: document.getElementById('app')!,
})

export default app
