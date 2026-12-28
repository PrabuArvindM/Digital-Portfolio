/* ==========================================================================
   PRABU ARVIND M - FIRESTORE FRONTEND BRIDGE FOR FIREBASE HOSTING
   Keeps local FastAPI & Render deployments unchanged while powering Firebase
   Hosting directly from Cloud Firestore with optional Render backend proxy.
   ========================================================================== */

(function initPortfolioFirebaseBridge() {
  const host = window.location.hostname;
  const port = window.location.port;
  const forceParam = new URLSearchParams(window.location.search).get('firebase') === '1';
  const isFirebaseHost =
    forceParam ||
    host.endsWith('.web.app') ||
    host.endsWith('.firebaseapp.com') ||
    port === '5000';

  if (!isFirebaseHost) {
    return;
  }

  if (typeof firebase === 'undefined' || !window.PORTFOLIO_FIREBASE_CONFIG) {
    console.warn('Firebase SDK or config missing; falling back to default fetch.');
    return;
  }

  if (!firebase.apps.length) {
    firebase.initializeApp(window.PORTFOLIO_FIREBASE_CONFIG);
  }

  const db = firebase.firestore();
  const originalFetch = window.fetch.bind(window);
  const renderBase = (window.RENDER_API_BASE || '').replace(/\/+$/, '');

  function jsonResponse(data, status = 200) {
    return new Response(JSON.stringify(data), {
      status,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  async function readCollectionOrdered(name, orderField, direction = 'asc') {
    const snap = await db.collection(name).orderBy(orderField, direction).get();
    return snap.docs.map(doc => doc.data());
  }

  async function handleBlogList(searchParams) {
    const category = (searchParams.get('category') || '').trim().toLowerCase();
    const search = (searchParams.get('search') || '').trim().toLowerCase();
    let blogs = await readCollectionOrdered('blogs', 'id', 'desc');

    if (category && category !== 'all') {
      blogs = blogs.filter(b => (b.category || '').toLowerCase() === category);
    }
    if (search) {
      blogs = blogs.filter(b =>
        (b.title || '').toLowerCase().includes(search) ||
        (b.summary || '').toLowerCase().includes(search) ||
        (b.content || '').toLowerCase().includes(search)
      );
    }
    return jsonResponse(blogs);
  }

  async function handleBlogDetail(slug) {
    const docRef = db.collection('blogs').doc(slug);
    const snap = await docRef.get();
    if (!snap.exists) {
      return jsonResponse({ detail: 'Blog post not found' }, 404);
    }

    const blog = snap.data();
    const nextViews = (typeof blog.views === 'number' ? blog.views : 0) + 1;
    docRef.update({ views: nextViews }).catch(() => {});
    blog.views = nextViews;

    const commentsSnap = await db.collection('comments')
      .where('blog_id', '==', blog.id)
      .get();
    blog.comments = commentsSnap.docs
      .map(d => d.data())
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));

    const allBlogs = await readCollectionOrdered('blogs', 'id', 'desc');
    blog.related_articles = allBlogs
      .filter(b => b.category === blog.category && b.slug !== slug)
      .slice(0, 3);

    return jsonResponse(blog);
  }

  async function handleAddComment(blogId, bodyText) {
    let payload = {};
    try {
      payload = JSON.parse(bodyText || '{}');
    } catch (e) {
      return jsonResponse({ detail: 'Invalid JSON payload' }, 400);
    }

    const authorName = (payload.author_name || '').trim();
    const comment = (payload.comment || '').trim();
    if (!authorName || !comment) {
      return jsonResponse({ detail: 'Author name and comment are required.' }, 400);
    }

    const docRef = await db.collection('comments').add({
      blog_id: Number(blogId),
      author_name: authorName,
      comment,
      created_at: new Date().toISOString()
    });

    return jsonResponse({
      status: 'success',
      id: docRef.id,
      message: 'Comment posted successfully!'
    });
  }

  async function forwardToRender(pathWithQuery, options) {
    if (!renderBase) {
      return jsonResponse(
        {
          detail:
            'Render backend URL (RENDER_API_BASE) is not configured yet for email/admin actions. Please email prabuarvind2005@gmail.com directly.'
        },
        503
      );
    }
    return originalFetch(`${renderBase}${pathWithQuery}`, options);
  }

  window.fetch = async function patchedFetch(resource, options = {}) {
    const rawUrl = typeof resource === 'string' ? resource : (resource && resource.url) || '';
    if (!rawUrl.startsWith('/api/')) {
      return originalFetch(resource, options);
    }

    const parsed = new URL(rawUrl, window.location.origin);
    const path = parsed.pathname;
    const method = ((options && options.method) || 'GET').toUpperCase();

    try {
      if (method === 'GET' && path === '/api/projects') {
        return jsonResponse(await readCollectionOrdered('projects', 'id', 'asc'));
      }

      if (method === 'GET' && path.startsWith('/api/projects/')) {
        const slug = decodeURIComponent(path.replace('/api/projects/', ''));
        const doc = await db.collection('projects').doc(slug).get();
        return doc.exists
          ? jsonResponse(doc.data())
          : jsonResponse({ detail: 'Project not found' }, 404);
      }

      if (method === 'GET' && path === '/api/github') {
        return jsonResponse(await readCollectionOrdered('github_repos', 'order', 'asc'));
      }

      if (method === 'GET' && path === '/api/patents') {
        return jsonResponse(await readCollectionOrdered('patents', 'id', 'asc'));
      }

      if (method === 'GET' && path === '/api/internships') {
        return jsonResponse(await readCollectionOrdered('internships', 'id', 'asc'));
      }

      if (method === 'GET' && path === '/api/certifications') {
        return jsonResponse(await readCollectionOrdered('certifications', 'id', 'asc'));
      }

      if (method === 'GET' && path === '/api/achievements') {
        return jsonResponse(await readCollectionOrdered('achievements', 'id', 'asc'));
      }

      if (method === 'GET' && path === '/api/jarvis-hub/newsletter') {
        const doc = await db.collection('jarvis_newsletters').doc('latest').get();
        return doc.exists
          ? jsonResponse(doc.data())
          : jsonResponse({ articles: [], date: '' });
      }

      if (method === 'GET' && path === '/api/jarvis-hub/news') {
        const doc = await db.collection('jarvis_newsletters').doc('latest').get();
        const data = doc.exists ? doc.data() : {};
        return jsonResponse({ news: data.articles || [] });
      }

      if (method === 'GET' && path === '/api/jarvis-hub/ocr-roadmap') {
        const doc = await db.collection('jarvis_guides').doc('ocr-roadmap').get();
        return doc.exists
          ? jsonResponse(doc.data())
          : jsonResponse({ detail: 'OCR guide not found' }, 404);
      }

      if (method === 'GET' && path === '/api/jarvis-hub/pegasus-roadmap') {
        const doc = await db.collection('jarvis_guides').doc('pegasus-roadmap').get();
        return doc.exists
          ? jsonResponse(doc.data())
          : jsonResponse({ detail: 'PEGASUS guide not found' }, 404);
      }

      if (method === 'POST' && path === '/api/jarvis-hub/refresh') {
        if (renderBase) {
          return await forwardToRender(parsed.pathname + parsed.search, options);
        }
        const doc = await db.collection('jarvis_newsletters').doc('latest').get();
        const newsletter = doc.exists ? doc.data() : { articles: [] };
        return jsonResponse({
          status: 'success',
          message: 'Loaded latest cached AI intelligence from Firestore.',
          newsletter
        });
      }

      if (method === 'GET' && path === '/api/blogs') {
        return await handleBlogList(parsed.searchParams);
      }

      const commentMatch = path.match(/^\/api\/blogs\/(\d+)\/comments$/);
      if (method === 'POST' && commentMatch) {
        return await handleAddComment(commentMatch[1], options && options.body);
      }

      if (method === 'GET' && path.startsWith('/api/blogs/')) {
        const slug = decodeURIComponent(path.replace('/api/blogs/', ''));
        return await handleBlogDetail(slug);
      }

      if (
        path === '/api/send-otp' ||
        path === '/api/verify-otp' ||
        path === '/api/contact' ||
        path === '/api/blogs/auth' ||
        (method === 'POST' && path === '/api/blogs')
      ) {
        return await forwardToRender(parsed.pathname + parsed.search, options);
      }

      if (path === '/api/health') {
        return jsonResponse({
          status: 'healthy',
          mode: 'firebase-hosting-firestore'
        });
      }

      return jsonResponse({ detail: `Endpoint '${path}' not supported on static host.` }, 404);
    } catch (err) {
      console.error('Firebase bridge error for', path, err);
      return jsonResponse({ detail: err.message || 'Firestore request failed' }, 500);
    }
  };
})();
