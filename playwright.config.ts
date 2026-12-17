import { defineConfig } from '@playwright/test';
export default defineConfig({testDir:'./tests/browser',use:{baseURL:'http://localhost:1420',viewport:{width:1440,height:1000}},webServer:{command:'npm run dev -- --host 127.0.0.1',url:'http://localhost:1420',reuseExistingServer:true},workers:1});
