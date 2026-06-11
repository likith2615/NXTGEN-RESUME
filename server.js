require('dotenv').config();
const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');

const PORT = process.env.PORT || 3000;
const DB_FILE = path.join(__dirname, 'db.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

// Ensure db.json exists
if (!fs.existsSync(DB_FILE)) {
  fs.writeFileSync(DB_FILE, JSON.stringify({
    users: [],
    profiles: [],
    documents: [],
    settings: {
      ownerApiKey: process.env.GEMINI_API_KEY,
      ownerQuotaLimit: 1000,
      ownerQuotaUsed: 0
    }
  }, null, 2));
}

// Helper: Read DB
function readDb() {
  try {
    return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch (e) {
    console.error("Error reading database:", e);
    return { users: [], profiles: [], documents: [], settings: {} };
  }
}

// Helper: Write DB
function writeDb(data) {
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2), 'utf8');
    return true;
  } catch (e) {
    console.error("Error writing database:", e);
    return false;
  }
}

// Helper: Parse POST JSON Body
function parseJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk.toString();
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        reject(e);
      }
    });
  });
}

// Helper: Send JSON response
function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

// Helper: Serve Static File
function serveFile(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const mimeTypes = {
    '.html': 'text/html',
    '.css': 'text/css',
    '.js': 'application/javascript',
    '.jsx': 'text/babel',
    '.json': 'application/json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon'
  };

  const contentType = mimeTypes[ext] || 'application/octet-stream';

  fs.readFile(filePath, (error, content) => {
    if (error) {
      if (error.code === 'ENOENT') {
        fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (err, indexContent) => {
          if (err) {
            res.writeHead(500);
            res.end('Error loading index.html');
          } else {
            res.writeHead(200, { 'Content-Type': 'text/html' });
            res.end(indexContent, 'utf-8');
          }
        });
      } else {
        res.writeHead(500);
        res.end(`Server Error: ${error.code}`);
      }
    } else {
      res.writeHead(200, { 'Content-Type': contentType });
      res.end(content, 'utf-8');
    }
  });
}

// Server Creation
const server = http.createServer(async (req, res) => {
  // CORS Headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, PUT, DELETE');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return;
  }

  const parsedUrl = url.parse(req.url, true);
  const pathname = parsedUrl.pathname;

  console.log(`${req.method} ${pathname}`);

  // Dynamic Portfolio Serving
  const portfolioMatch = pathname.match(/^\/portfolio\/([a-zA-Z0-9_-]+)$/);
  if (portfolioMatch && req.method === 'GET') {
    const username = portfolioMatch[1].toLowerCase();
    const db = readDb();

    // Find profile
    const profile = db.profiles.find(p => {
      const urlPart = p.personal?.portfolio || '';
      return urlPart.toLowerCase().endsWith(`/portfolio/${username}`) ||
        (p.personal?.fullName && p.personal.fullName.toLowerCase().replace(/\s+/g, '') === username);
    });

    if (!profile) {
      res.writeHead(404, { 'Content-Type': 'text/html' });
      res.end(`
        <html>
          <head>
            <title>Portfolio Not Found</title>
            <script src="https://cdn.tailwindcss.com"></script>
          </head>
          <body class="bg-slate-950 text-white flex flex-col justify-center items-center h-screen font-sans">
            <div class="text-center p-8 bg-slate-900 rounded-xl shadow-2xl border border-slate-800 max-w-md">
              <h1 class="text-4xl font-extrabold text-indigo-400 mb-4">404</h1>
              <p class="text-xl font-semibold mb-6">Portfolio Not Found</p>
              <p class="text-slate-400 mb-8">The portfolio for user <strong>${username}</strong> has not been generated or does not exist yet.</p>
              <a href="/" class="px-6 py-3 bg-indigo-600 hover:bg-indigo-500 rounded-lg font-medium transition-all shadow-lg">Go to NXTGEN-RESUME</a>
            </div>
          </body>
        </html>
      `);
      return;
    }

    // Find saved portfolio details
    const portfolioDoc = db.documents.find(d => d.userId === profile.userId && d.type === 'portfolio');
    const theme = portfolioDoc ? portfolioDoc.content.theme : 'developer';
    const docContent = portfolioDoc ? portfolioDoc.content : {};

    // Compile beautiful page template
    const portfolioHtml = generatePortfolioHtml(profile, theme, docContent);
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(portfolioHtml);
    return;
  }

  // --- API Routes ---

  // Auth: Login
  if (pathname === '/api/auth/login' && req.method === 'POST') {
    try {
      const body = await parseJsonBody(req);
      const db = readDb();
      const user = db.users.find(u => u.email.toLowerCase() === body.email.toLowerCase() && u.password === body.password);

      if (user) {
        sendJson(res, 200, {
          success: true,
          user: { id: user.id, email: user.email, name: user.name, role: user.role, aiRequestsUsed: user.aiRequestsUsed || 0 }
        });
      } else {
        sendJson(res, 401, { success: false, error: 'Invalid email or password.' });
      }
    } catch (e) {
      sendJson(res, 400, { success: false, error: 'Bad request.' });
    }
    return;
  }

  // Auth: Register
  if (pathname === '/api/auth/register' && req.method === 'POST') {
    try {
      const body = await parseJsonBody(req);
      const db = readDb();

      if (!body.email || !body.password || !body.name) {
        sendJson(res, 400, { success: false, error: 'All fields are required.' });
        return;
      }

      if (db.users.some(u => u.email.toLowerCase() === body.email.toLowerCase())) {
        sendJson(res, 400, { success: false, error: 'User already exists with this email.' });
        return;
      }

      const newUser = {
        id: 'user-' + Date.now(),
        email: body.email,
        password: body.password,
        name: body.name,
        role: 'user',
        createdAt: new Date().toISOString(),
        aiRequestsUsed: 0
      };

      db.users.push(newUser);

      // Initialize profile structure
      const newProfile = {
        userId: newUser.id,
        personal: {
          fullName: newUser.name,
          email: newUser.email,
          phone: '',
          location: '',
          linkedin: '',
          github: '',
          portfolio: `http://localhost:3000/portfolio/${newUser.name.toLowerCase().replace(/\s+/g, '')}`
        },
        education: [],
        skills: { technical: [], soft: [], tools: [] },
        projects: [],
        experience: [],
        certifications: [],
        achievements: [],
        careerGoal: ''
      };
      db.profiles.push(newProfile);

      writeDb(db);

      sendJson(res, 200, {
        success: true,
        user: { id: newUser.id, email: newUser.email, name: newUser.name, role: newUser.role, aiRequestsUsed: 0 }
      });
    } catch (e) {
      sendJson(res, 400, { success: false, error: 'Bad request.' });
    }
    return;
  }

  // Profile: Get
  if (pathname === '/api/profile' && req.method === 'GET') {
    const userId = parsedUrl.query.userId;
    if (!userId) {
      sendJson(res, 400, { error: 'userId is required' });
      return;
    }
    const db = readDb();
    const profile = db.profiles.find(p => p.userId === userId);
    sendJson(res, 200, profile || {});
    return;
  }

  // Profile: Save
  if (pathname === '/api/profile' && req.method === 'POST') {
    try {
      const body = await parseJsonBody(req);
      const db = readDb();
      const idx = db.profiles.findIndex(p => p.userId === body.userId);

      if (idx !== -1) {
        db.profiles[idx] = body;
      } else {
        db.profiles.push(body);
      }

      writeDb(db);
      sendJson(res, 200, { success: true });
    } catch (e) {
      sendJson(res, 400, { success: false, error: 'Bad request.' });
    }
    return;
  }

  // Documents: Get
  if (pathname === '/api/documents' && req.method === 'GET') {
    const userId = parsedUrl.query.userId;
    if (!userId) {
      sendJson(res, 400, { error: 'userId is required' });
      return;
    }
    const db = readDb();
    const userDocs = db.documents.filter(d => d.userId === userId);
    sendJson(res, 200, userDocs);
    return;
  }

  // Documents: Save
  if (pathname === '/api/documents' && req.method === 'POST') {
    try {
      const doc = await parseJsonBody(req);
      const db = readDb();

      if (!doc.userId || !doc.type || !doc.title) {
        sendJson(res, 400, { success: false, error: 'userId, type, and title are required.' });
        return;
      }

      const existingIdx = db.documents.findIndex(d => d.userId === doc.userId && d.type === doc.type && d.title === doc.title);

      if (existingIdx !== -1) {
        db.documents[existingIdx] = {
          ...db.documents[existingIdx],
          ...doc,
          updatedAt: new Date().toISOString()
        };
      } else {
        const newDoc = {
          id: 'doc-' + Date.now(),
          ...doc,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };
        db.documents.push(newDoc);
      }

      writeDb(db);
      sendJson(res, 200, { success: true });
    } catch (e) {
      sendJson(res, 400, { success: false, error: 'Bad request.' });
    }
    return;
  }

  // Documents: Delete
  if (pathname === '/api/documents' && req.method === 'DELETE') {
    const docId = parsedUrl.query.id;
    const userId = parsedUrl.query.userId;
    if (!docId || !userId) {
      sendJson(res, 400, { error: 'id and userId are required.' });
      return;
    }
    const db = readDb();
    db.documents = db.documents.filter(d => !(d.id === docId && d.userId === userId));
    writeDb(db);
    sendJson(res, 200, { success: true });
    return;
  }

  // Quota: Get AI Requests Used
  if (pathname === '/api/quota' && req.method === 'GET') {
    const userId = parsedUrl.query.userId;
    if (!userId) {
      sendJson(res, 400, { error: 'userId is required' });
      return;
    }
    const db = readDb();
    const user = db.users.find(u => u.id === userId);
    sendJson(res, 200, { aiRequestsUsed: user ? (user.aiRequestsUsed || 0) : 0 });
    return;
  }

  // Quota: Increment AI Requests
  if (pathname === '/api/quota/increment' && req.method === 'POST') {
    try {
      const body = await parseJsonBody(req);
      const db = readDb();
      const user = db.users.find(u => u.id === body.userId);

      if (user) {
        user.aiRequestsUsed = (user.aiRequestsUsed || 0) + 1;

        // Track overall owner usage count
        if (db.settings) {
          db.settings.ownerQuotaUsed = (db.settings.ownerQuotaUsed || 0) + 1;
        }

        writeDb(db);
        sendJson(res, 200, { success: true, aiRequestsUsed: user.aiRequestsUsed });
      } else {
        sendJson(res, 404, { success: false, error: 'User not found.' });
      }
    } catch (e) {
      sendJson(res, 400, { success: false, error: 'Bad request.' });
    }
    return;
  }

  // Settings: Get Public Settings
  if (pathname === '/api/settings' && req.method === 'GET') {
    const db = readDb();
    const settings = { ...db.settings };
    const rawKey = process.env.GEMINI_API_KEY || settings.ownerApiKey || '';
    // Bypasses sending actual owner key to standard clients, returns limit metadata
    settings.ownerApiKey = rawKey ? `${rawKey.slice(0, 5)}...${rawKey.slice(-5)}` : '';
    sendJson(res, 200, settings);
    return;
  }

  // AI Proxy: Generate content securely without leaking the API key to the client
  if (pathname === '/api/ai/generate' && req.method === 'POST') {
    try {
      const body = await parseJsonBody(req);
      const { userId, promptText, usePersonalKey, personalApiKey } = body;

      if (!userId || !promptText) {
        sendJson(res, 400, { error: 'userId and promptText are required.' });
        return;
      }

      const db = readDb();
      const user = db.users.find(u => u.id === userId);
      if (!user) {
        sendJson(res, 404, { error: 'User not found.' });
        return;
      }

      let apiKey = '';
      if (usePersonalKey) {
        apiKey = personalApiKey;
        if (!apiKey) {
          sendJson(res, 400, { error: 'Personal API key is missing.' });
          return;
        }
      } else {
        // Enforce platform quota check
        if ((user.aiRequestsUsed || 0) >= 10) {
          sendJson(res, 403, { error: 'Quota limit of 10 requests reached.', quotaExceeded: true });
          return;
        }
        apiKey = process.env.GEMINI_API_KEY || db.settings?.ownerApiKey || '';
        if (!apiKey) {
          sendJson(res, 500, { error: 'Platform API key is not configured.' });
          return;
        }
      }

      // Perform request to Gemini API securely from backend
      const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`;
      const response = await fetch(geminiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: promptText }] }]
        })
      });

      const resData = await response.json();

      if (resData.error) {
        sendJson(res, 400, { error: resData.error.message });
        return;
      }

      const generatedText = resData.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!generatedText) {
        sendJson(res, 500, { error: 'No text generated from Gemini.' });
        return;
      }

      // If successful and using platform key, increment quota in database
      let updatedAiRequestsUsed = user.aiRequestsUsed || 0;
      if (!usePersonalKey) {
        user.aiRequestsUsed = (user.aiRequestsUsed || 0) + 1;
        if (db.settings) {
          db.settings.ownerQuotaUsed = (db.settings.ownerQuotaUsed || 0) + 1;
        }
        writeDb(db);
        updatedAiRequestsUsed = user.aiRequestsUsed;
      }

      sendJson(res, 200, { text: generatedText, aiRequestsUsed: updatedAiRequestsUsed });
    } catch (e) {
      let errMessage = e?.stack || e?.message || String(e);
      if (apiKey) {
        errMessage = errMessage.split(apiKey).join('[REDACTED_API_KEY]');
      }
      console.error("AI Proxy Error:", errMessage);
      sendJson(res, 500, { error: 'Internal server error processing AI request.' });
    }
    return;
  }

  // --- Serve Static Assets ---
  let reqPath = pathname;
  if (reqPath === '/') {
    reqPath = '/index.html';
  }
  const filePath = path.join(PUBLIC_DIR, reqPath);
  serveFile(res, filePath);
});

// Dynamic Portfolio HTML generator
function generatePortfolioHtml(profile, theme, docContent) {
  const name = profile.personal?.fullName || "NXTGEN Student";
  const bio = profile.careerGoal ? `Aspiring ${profile.careerGoal}` : "NXTGEN Career Builder";
  const email = profile.personal?.email || "";
  const phone = profile.personal?.phone || "";
  const loc = profile.personal?.location || "";
  const linkedin = profile.personal?.linkedin || "";
  const github = profile.personal?.github || "";

  const skills = profile.skills?.technical || [];
  const softSkills = profile.skills?.soft || [];
  const tools = profile.skills?.tools || [];
  const projects = profile.projects || [];
  const exp = profile.experience || [];
  const certs = profile.certifications || [];
  const achievements = profile.achievements || [];

  let themeClass = "from-slate-900 via-indigo-950 to-slate-900 text-white";
  let accentColor = "text-indigo-400";
  let btnClass = "bg-indigo-600 hover:bg-indigo-500 shadow-indigo-900/40";
  let borderClass = "border-indigo-500/20";
  let cardClass = "bg-slate-800/50 backdrop-blur-md border border-slate-700/50";
  let skillTagClass = "bg-indigo-500/10 text-indigo-300 border border-indigo-500/20";

  if (theme === 'designer') {
    themeClass = "from-zinc-950 via-rose-950 to-black text-zinc-100";
    accentColor = "text-rose-400";
    btnClass = "bg-rose-600 hover:bg-rose-500 shadow-rose-900/40";
    borderClass = "border-rose-500/20";
    cardClass = "bg-zinc-900/60 backdrop-blur-md border border-zinc-800";
    skillTagClass = "bg-rose-500/10 text-rose-300 border border-rose-500/20";
  } else if (theme === 'student') {
    themeClass = "from-sky-950 via-teal-950 to-slate-950 text-slate-100";
    accentColor = "text-teal-400";
    btnClass = "bg-teal-600 hover:bg-teal-500 shadow-teal-900/40";
    borderClass = "border-teal-500/20";
    cardClass = "bg-slate-900/70 backdrop-blur-md border border-teal-950";
    skillTagClass = "bg-teal-500/10 text-teal-300 border border-teal-500/20";
  } else if (theme === 'corporate') {
    themeClass = "from-blue-950 via-slate-900 to-blue-950 text-slate-100";
    accentColor = "text-blue-400";
    btnClass = "bg-blue-600 hover:bg-blue-500 shadow-blue-900/40";
    borderClass = "border-blue-500/20";
    cardClass = "bg-slate-900/80 backdrop-blur-lg border border-slate-800";
    skillTagClass = "bg-blue-500/10 text-blue-300 border border-blue-500/20";
  }

  return `<!DOCTYPE html>
<html lang="en" class="scroll-smooth">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${name} | Portfolio</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@300;400;500;600;700;800&display=swap" rel="stylesheet">
  <style>
    body {
      font-family: 'Plus Jakarta Sans', sans-serif;
    }
  </style>
</head>
<body class="bg-gradient-to-br ${themeClass} min-h-screen">

  <header class="sticky top-0 z-50 bg-black/30 backdrop-blur-md border-b border-white/5">
    <nav class="max-w-6xl mx-auto px-6 py-4 flex justify-between items-center">
      <span class="text-xl font-bold tracking-tight bg-clip-text text-transparent bg-gradient-to-r from-white to-gray-400">${name}</span>
      <div class="hidden md:flex items-center gap-8 text-sm font-medium text-gray-400">
        <a href="#about" class="hover:text-white transition-colors">About</a>
        <a href="#skills" class="hover:text-white transition-colors">Skills</a>
        <a href="#projects" class="hover:text-white transition-colors">Projects</a>
        ${exp.length > 0 ? `<a href="#experience" class="hover:text-white transition-colors">Experience</a>` : ''}
        ${certs.length > 0 ? `<a href="#certifications" class="hover:text-white transition-colors">Certifications</a>` : ''}
        <a href="#contact" class="px-4 py-2 rounded-lg text-white ${btnClass} transition-all font-semibold">Contact</a>
      </div>
    </nav>
  </header>

  <section class="max-w-6xl mx-auto px-6 py-24 md:py-32 flex flex-col justify-center items-center text-center relative overflow-hidden">
    <div class="absolute -top-40 w-96 h-96 bg-indigo-500/10 rounded-full blur-3xl -z-10"></div>
    <span class="px-4 py-1.5 rounded-full text-xs font-semibold uppercase tracking-wider bg-white/5 border border-white/10 ${accentColor} mb-6">Student Portfolio</span>
    <h1 class="text-5xl md:text-7xl font-extrabold tracking-tight mb-6 bg-clip-text text-transparent bg-gradient-to-r from-white via-gray-100 to-gray-400">
      Hi, I'm <span class="${accentColor}">${name}</span>
    </h1>
    <p class="text-lg md:text-2xl text-gray-400 max-w-2xl mb-10 leading-relaxed font-light">${bio}</p>
    <div class="flex gap-4">
      <a href="#projects" class="px-6 py-3 rounded-lg text-white ${btnClass} transition-all font-semibold shadow-lg">View Work</a>
      <a href="#contact" class="px-6 py-3 rounded-lg border border-white/10 bg-white/5 hover:bg-white/10 transition-all font-semibold">Contact Me</a>
    </div>
  </section>

  <section id="about" class="max-w-6xl mx-auto px-6 py-20 border-t border-white/5">
    <div class="grid md:grid-cols-3 gap-12">
      <div>
        <h2 class="text-3xl font-bold tracking-tight mb-4">About Me</h2>
        <div class="w-16 h-1 bg-gradient-to-r from-indigo-500 to-cyan-500 rounded-full"></div>
      </div>
      <div class="md:col-span-2 text-gray-400 leading-relaxed font-light space-y-4 text-lg">
        <p>${docContent.aboutSummary || `I am an aspiring student professional focused on completing my milestones in ${profile.careerGoal || 'technology'}. I enjoy engineering software, contributing to student groups, and seeking internships.`}</p>
        <div class="grid grid-cols-2 gap-4 pt-4 text-sm font-medium">
          ${loc ? `<div><span class="text-white block font-semibold">Location:</span> ${loc}</div>` : ''}
          ${email ? `<div><span class="text-white block font-semibold">Email:</span> ${email}</div>` : ''}
          ${linkedin ? `<div><span class="text-white block font-semibold">LinkedIn:</span> <a href="${linkedin}" class="${accentColor} hover:underline" target="_blank">View Profile</a></div>` : ''}
          ${github ? `<div><span class="text-white block font-semibold">GitHub:</span> <a href="${github}" class="${accentColor} hover:underline" target="_blank">View Code</a></div>` : ''}
        </div>
      </div>
    </div>
  </section>

  <section id="skills" class="max-w-6xl mx-auto px-6 py-20 border-t border-white/5">
    <div class="mb-12">
      <h2 class="text-3xl font-bold tracking-tight mb-2">My Skills</h2>
    </div>
    <div class="grid md:grid-cols-3 gap-8">
      <div class="${cardClass} p-8 rounded-2xl">
        <h3 class="text-xl font-bold mb-4 text-white">Technical</h3>
        <div class="flex flex-wrap gap-2">
          ${skills.map(s => `<span class="px-3 py-1 text-xs rounded-lg font-medium ${skillTagClass}">${s}</span>`).join('')}
        </div>
      </div>
      <div class="${cardClass} p-8 rounded-2xl">
        <h3 class="text-xl font-bold mb-4 text-white">Soft Skills</h3>
        <div class="flex flex-wrap gap-2">
          ${softSkills.map(s => `<span class="px-3 py-1 text-xs rounded-lg font-medium bg-white/5 text-gray-300 border border-white/10">${s}</span>`).join('')}
        </div>
      </div>
      <div class="${cardClass} p-8 rounded-2xl">
        <h3 class="text-xl font-bold mb-4 text-white">Tools & Systems</h3>
        <div class="flex flex-wrap gap-2">
          ${tools.map(s => `<span class="px-3 py-1 text-xs rounded-lg font-medium bg-white/5 text-gray-300 border border-white/10">${s}</span>`).join('')}
        </div>
      </div>
    </div>
  </section>

  <section id="projects" class="max-w-6xl mx-auto px-6 py-20 border-t border-white/5">
    <div class="mb-12">
      <h2 class="text-3xl font-bold tracking-tight mb-2">Projects</h2>
    </div>
    <div class="grid md:grid-cols-2 gap-8">
      ${projects.map(p => `
        <div class="${cardClass} p-8 rounded-2xl flex flex-col justify-between hover:scale-[1.01] transition-transform duration-300">
          <div>
            <h3 class="text-2xl font-bold text-white mb-3">${p.title}</h3>
            <p class="text-gray-400 font-light mb-6 text-sm leading-relaxed">${p.description}</p>
            <div class="flex flex-wrap gap-2 mb-6">
              ${p.technologies.split(',').map(tech => `<span class="px-2 py-0.5 text-[11px] rounded bg-white/5 text-gray-300 border border-white/5">${tech.trim()}</span>`).join('')}
            </div>
          </div>
          <div class="flex gap-4 border-t border-white/5 pt-4 text-xs font-semibold">
            ${p.github ? `<a href="${p.github}" target="_blank" class="${accentColor} hover:underline">GitHub</a>` : ''}
            ${p.live ? `<a href="${p.live}" target="_blank" class="${accentColor} hover:underline">Live Link</a>` : ''}
          </div>
        </div>
      `).join('')}
    </div>
  </section>

  ${exp.length > 0 ? `
  <section id="experience" class="max-w-6xl mx-auto px-6 py-20 border-t border-white/5">
    <div class="mb-12">
      <h2 class="text-3xl font-bold tracking-tight mb-2">Internships & Work</h2>
    </div>
    <div class="space-y-6">
      ${exp.map(e => `
        <div class="${cardClass} p-8 rounded-2xl flex flex-col md:flex-row md:justify-between md:items-start gap-4">
          <div>
            <h3 class="text-xl font-bold text-white">${e.role}</h3>
            <p class="text-gray-450 font-medium text-sm mt-1">${e.company}</p>
            <p class="text-gray-400 font-light text-sm mt-4 leading-relaxed">${e.description}</p>
          </div>
          <span class="text-xs font-semibold px-3 py-1.5 rounded-lg bg-white/5 text-gray-300 border border-white/10 whitespace-nowrap">${e.duration}</span>
        </div>
      `).join('')}
    </div>
  </section>
  ` : ''}

  ${certs.length > 0 ? `
  <section id="certifications" class="max-w-6xl mx-auto px-6 py-20 border-t border-white/5">
    <div class="mb-12">
      <h2 class="text-3xl font-bold tracking-tight mb-2">Certifications</h2>
    </div>
    <div class="grid md:grid-cols-3 gap-6">
      ${certs.map(c => `
        <div class="${cardClass} p-6 rounded-2xl">
          <h3 class="text-lg font-bold text-white mb-1">${c.name}</h3>
          <p class="text-sm text-gray-450 mb-4">${c.issuer}</p>
          <span class="text-xs text-slate-500">${c.date}</span>
        </div>
      `).join('')}
    </div>
  </section>
  ` : ''}

  <section id="contact" class="max-w-6xl mx-auto px-6 py-20 border-t border-white/5 mb-16">
    <div class="grid md:grid-cols-3 gap-12">
      <div>
        <h2 class="text-3xl font-bold tracking-tight mb-4">Contact</h2>
        <div class="space-y-4 text-sm text-gray-400">
          ${email ? `<p><strong class="text-white block">Email:</strong> ${email}</p>` : ''}
          ${phone ? `<p><strong class="text-white block">Phone:</strong> ${phone}</p>` : ''}
        </div>
      </div>
      <div class="md:col-span-2">
        <form class="${cardClass} p-8 rounded-2xl space-y-6" onsubmit="event.preventDefault(); alert('Message sent!');">
          <div class="grid md:grid-cols-2 gap-6">
            <div>
              <label class="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">Name</label>
              <input type="text" required class="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-3 text-white focus:outline-none focus:border-indigo-500 text-sm">
            </div>
            <div>
              <label class="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">Email</label>
              <input type="email" required class="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-3 text-white focus:outline-none focus:border-indigo-500 text-sm">
            </div>
          </div>
          <div>
            <label class="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">Message</label>
            <textarea rows="5" required class="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-3 text-white focus:outline-none focus:border-indigo-500 text-sm"></textarea>
          </div>
          <button type="submit" class="w-full py-3 rounded-lg text-white font-semibold ${btnClass} transition-all shadow-lg">Send</button>
        </form>
      </div>
    </div>
  </section>

  <footer class="border-t border-white/5 bg-black/40 py-8 text-center text-xs text-slate-500">
    <p>&copy; ${new Date().getFullYear()} ${name}. Powered by NXTGEN-RESUME.</p>
  </footer>

</body>
</html>`;
}

server.listen(PORT, () => {
  console.log(`Server is running at http://localhost:${PORT}`);
});
