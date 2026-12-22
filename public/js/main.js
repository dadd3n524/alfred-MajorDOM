
function alfredFormatHtmlMessage(raw) {
  let s = String(raw || "");
  s = s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  s = s.replace(/^####\s+(.*)$/gm, "<h4>$1</h4>");
  s = s.replace(/^###\s+(.*)$/gm, "<h3>$1</h3>");
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.split("\n").join("<br>");
  return s;
}
function alfredShouldUseTypewriter() {
  return Boolean(window.__alfredTypewriterEnabled) && !Boolean(window.__alfredIsInitialPageLoad);
}






// ========================================
// 1. CONFIGURATION ET TRADUCTIONS
// ========================================

const alfred_TRANSLATIONS = {
    'fr': {
        welcome: { title: 'Bienvenue sur alfred - MajorDOM', subtitle: 'Votre Assistant IA' },
        refresh: { title: 'Actualiser la conversation', refreshing: 'Actualisation en cours...' },
        input: { placeholder: 'Saisissez votre question ici...', typing: "💭 En train d'écrire..." },
        footer: { feedback: 'Faites-nous part de vos suggestions ou commentaires', addNumber: "Ajouter une entrée à la base de données" },
        feedbackModal: { title: 'Vos suggestions et commentaires', placeholder: 'Saisissez votre message ici...', submit: 'Envoyer', cancel: 'Annuler' },
        addRepertoireModal: { title: "Ajouter une entrée", labelCountry: "Pays", labelCity: "Ville", labelService: "Service", labelNumber: "Numéro", sending: "Envoi en cours...", addSuccess: "Entrée ajoutée avec succès !", addError: "Erreur lors de l'ajout.", allFieldsRequired: "Tous les champs sont obligatoires." },
        alfredMenu: { title: '📁 Sélection de la base de données', instructions: 'Choisissez la base de données à analyser.', apply: 'Appliquer', cancel: 'Annuler', selectionConfirmation: '✅ Base de données {modelName}', statusCurrent: '✅ Actuel', statusAvailable: '🟢 Disponible', statusLocked: '🔒 Verrouillé' },
        login: {
            username: "Adresse e-mail",
            password: "Mot de passe",
            loginButton: "Connexion",
	    resendButton: "Renvoyer l'e-mail",
            guestButton: "Invité",
            assistance: "Assistance",
            error: "E-mail ou mot de passe incorrect.",
            errorNotVerified: "Compte non vérifié. Veuillez consulter vos e-mails.",
            registerLink: "Créer un compte",
            backToLoginLink: "Retour à la connexion"
        },
        register: {
            title: "Créer un nouveau compte",
            username: "Adresse e-mail",
            password: "Mot de passe",
            confirm: "Confirmez le mot de passe",
            registerButton: "S'inscrire",
            errorMatch: "Les mots de passe ne correspondent pas.",
            errorExists: "Cette adresse e-mail est déjà utilisée.",
            errorServer: "Erreur du serveur. Veuillez réessayer.",
            success: "Inscription réussie ! Veuillez consulter votre boîte de réception pour activer votre compte."
        }
    },
    'en': {
        welcome: { title: 'Welcome to alfred-MajorDOM', subtitle: 'Your AI Assistant' },
        refresh: { title: 'Refresh conversation', refreshing: 'Refreshing...' },
        input: { placeholder: 'Type your question here...', typing: '💭 Typing...' },
        footer: { feedback: 'Share your suggestions or feedback with us', addNumber: "Add an entry to the database" },
        feedbackModal: { title: 'Your suggestions and comments', placeholder: 'Type your message here...', submit: 'Submit', cancel: 'Cancel' },
        addRepertoireModal: { title: "Add an entry", labelCountry: "Country", labelCity: "City", labelService: "Service", labelNumber: "Number", sending: "Sending...", addSuccess: "Entry added successfully!", addError: "Error while adding.", allFieldsRequired: "All fields are required." },
        alfredMenu: { title: '📁 Database Selection', instructions: 'Choose the database to analyze.', apply: 'Apply', cancel: 'Cancel', selectionConfirmation: '✅ Database {modelName}', statusCurrent: '✅ Current', statusAvailable: '🟢 Available', statusLocked: '🔒 Locked' },
        login: {
            username: "Email address",
            password: "Password",
            loginButton: "Login",
	    resendButton: "Send the e-mail again",
            guestButton: "Guest",
            assistance: "Support",
            error: "Incorrect email or password.",
            errorNotVerified: "Account not verified. Please check your email.",
            registerLink: "Create an account",
            backToLoginLink: "Back to login"
        },
        register: {
            title: "Create a new account",
            username: "Email address",
            password: "Password",
            confirm: "Confirm password",
            registerButton: "Sign Up",
            errorMatch: "Passwords do not match.",
            errorExists: "This email address is already in use.",
            errorServer: "Server error. Please try again.",
            success: "Registration successful! Please check your email inbox to activate your account."
        }
    }
};


const activerEcranConnexion = false;

// Variables globales
let alfredLanguage = 'fr';
let loginLanguage = 'fr';
window.selectedSheet = 'alfred - MajorDOM';
let currentUserEmail = null; // CORRECTION : Déclaration unique
let attachedFiles = [];
let pendingSearchQuery = null;
let originalUserPrompt = '';
let currentConversationId = null;
let pendingFileContent = null;
let isProcessingQuery = false;
function setLocalQueryProcessing(active, targetNode = null) {
    isProcessingQuery = Boolean(active);
    window._alfredQueryProcessing = isProcessingQuery;
    if (!isProcessingQuery) {
        window._alfredTargetNode = "";
    } else if (typeof targetNode === "string") {
        window._alfredTargetNode = targetNode.trim();
    }
    window.dispatchEvent(new CustomEvent("alfred:query-state", {
        detail: {
            processing: isProcessingQuery,
            target_node: window._alfredTargetNode || ""
        }
    }));
}

const messageQueue = [];

// ========================================
// 2. INITIALISATION
// ========================================

document.addEventListener('DOMContentLoaded', function() {
    // On appelle setupEventListeners en premier pour que tout soit prêt
    setupEventListeners();
    setalfredLanguage('fr');
    loadDocumentHistory(); 

    const savedEmail = sessionStorage.getItem('userEmail');

    if (savedEmail) {
        // Un utilisateur est déjà connecté dans cette session
        currentUserEmail = savedEmail;
        unlockApp();
        refreshAllData(); // On charge les données après avoir déverrouillé
    } else {
        fetch("/api/session/status", { credentials: 'include' })
            .then(r => r.ok ? r.json() : null)
            .then(sessData => {
                const email = sessData && sessData.authenticated && sessData.user && sessData.user.email
                    ? sessData.user.email
                    : null;
                if (email) {
                    currentUserEmail = email;
                    sessionStorage.setItem("userEmail", email);
                    unlockApp();
                    refreshAllData();
                } else if (activerEcranConnexion) {
                    showLoginScreen();
                } else {
                    unlockApp(true);
                    refreshAllData();
                }
            })
            .catch(() => {
                if (activerEcranConnexion) {
                    showLoginScreen();
                } else {
                    unlockApp(true);
                    refreshAllData();
                }
            });
    }
    if (false) {
        // Le mode connexion est désactivé, on passe en invité par défaut
        unlockApp(true);
        refreshAllData();
    }
});

// ========================================
// 3. GESTION DES ÉVÉNEMENTS
// ========================================

function setupEventListeners() {
    // Helper pour attacher un écouteur en toute sécurité (évite le plantage si l'élément est null)
    const safeAdd = (id, type, handler) => {
        const el = typeof id === 'string' ? document.getElementById(id) : id;
        if (el) {
            el.addEventListener(type, handler);
        } else {
            console.warn(`⚠️ [DOM] Éléments introuvable pour l'ID: '${id}'`);
        }
    };

    // Navigation principale
    safeAdd('btn1', 'click', () => showSection('section-home', 'btn1'));
    safeAdd('btn2', 'click', () => showSection('section-news', 'btn2'));
    safeAdd('btn3', 'click', () => showSection('section-meteo', 'btn3'));
    safeAdd('btn4', 'click', () => showSection('section-esra', 'btn4'));
    safeAdd('btn5', 'click', () => {
        showSection('section-archives', 'btn5');
        loadDocumentHistory();
    });
    safeAdd('btn6', 'click', () => showSection('section-alfred', 'btn6'));

    // Connexion, Enregistrement et Invité
    safeAdd('login-btn', 'click', handleLogin);
    safeAdd('guest-btn', 'click', handleGuestLogin);
    safeAdd('register-btn', 'click', handleRegister);
    safeAdd('password', 'keypress', e => { if (e.key === 'Enter') handleLogin(); });
    safeAdd('email', 'keypress', e => { if (e.key === 'Enter') handleLogin(); });

    // Liens modales connexion/enregistrement
    safeAdd('register-link', 'click', showRegisterModal);
    safeAdd('back-to-login-link', 'click', showLoginModal);

    // Boutons de l'interface
    const feedbackSubmit = document.querySelector('#feedbackModal .submit-btn');
    if (feedbackSubmit) feedbackSubmit.addEventListener('click', submitFeedback);


    safeAdd('alfred-footer-add-number', 'click', openAddRepertoireModal);

    // Confirmations
    safeAdd('confirm-search-btn', 'click', confirmInternetSearch);
    safeAdd('cancel-search-btn', 'click', hideSearchConfirmation);
    safeAdd('confirm-file-btn', 'click', confirmFileGeneration);
    safeAdd('cancel-file-btn', 'click', cancelFileGeneration);

    // Écouteur pour l'historique
    safeAdd('conversation-switcher', 'change', (e) => { loadConversation(e.target.value); if (e.target && typeof e.target.blur === 'function') e.target.blur(); });

    // Actions du Chat
    safeAdd('alfred-send-btn', 'click', sendalfredMessage);
    safeAdd('alfred-message-input', 'keydown', e => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            sendalfredMessage();
        }
    });
    safeAdd('alfred-refresh-btn', 'click', startNewConversation);

    // Auto-ajustement Textarea
    const inputArea = document.getElementById('alfred-message-input');
    if (inputArea) {
        inputArea.addEventListener('input', () => autoResizeTextarea(inputArea));
    }

    // Joindre un fichier & Drag & Drop
    const attachBtn = document.getElementById('alfred-attach-btn');
    const fileInput = document.getElementById('alfred-file-input');
    const chatArea = document.querySelector('.alfred-chat-area');

    if (attachBtn && fileInput) {
        attachBtn.addEventListener('click', () => fileInput.click());
        fileInput.addEventListener('change', (event) => {
            addFiles(event.target.files);
            fileInput.value = '';
        });
    }

    if (chatArea) {
        chatArea.addEventListener('dragover', (event) => {
            event.preventDefault();
            chatArea.classList.add('dragover');
        });
        chatArea.addEventListener('dragleave', () => chatArea.classList.remove('dragover'));
        chatArea.addEventListener('drop', (event) => {
            event.preventDefault();
            chatArea.classList.remove('dragover');
            addFiles(event.dataTransfer.files);
        });
    }

    // Modales & Overlays
    safeAdd('alfred-menu-btn', 'click', selectalfredModal);
    safeAdd('alfredSelectOverlay', 'click', closealfredSelectModal);
    safeAdd('alfredApplyBtn', 'click', applyalfredSelection);
    safeAdd('alfredCancelBtn', 'click', closealfredSelectModal);

    safeAdd('alfred-footer-feedback', 'click', openFeedbackModal);
    safeAdd('profileOverlay', 'click', closeProfileModal);

    safeAdd('appSettingsOverlay', 'click', closeAppSettingsModal);

    document.querySelectorAll('.alfred-model-item:not(.disabled)').forEach(item => {
        item.addEventListener('click', function() {
            document.querySelectorAll('.alfred-model-item').forEach(model => model.classList.remove('active'));
            this.classList.add('active');
            updateAllModelStatuses();
        });
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            closealfredSelectModal();
            closeFeedbackModal();
            closeAddRepertoireModal();
            closeProfileModal();
        }
    });

    // Menu popup du footer
    const footerMenuBtn = document.getElementById('footer-menu-btn');
    const footerPopupMenu = document.getElementById('footer-popup-menu');
    if (footerMenuBtn && footerPopupMenu) {
        footerMenuBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            footerPopupMenu.classList.toggle('hidden');
        });
        document.addEventListener('click', () => {
            if (!footerPopupMenu.classList.contains('hidden')) {
                footerPopupMenu.classList.add('hidden');
            }
        });
    }

    // Actions compte

    safeAdd('kb-upload-btn', 'click', (e) => {
        e.preventDefault();
        handleKnowledgeBaseUpload(e);
    });


}


// ===== FONCTIONS DE GESTION DES FICHIERS =====
// Ajoute les fichiers à la liste globale et met à jour l'affichage
function addFiles(files) {
    for (const file of files) {
        // Retire le filtre sur les types de fichiers
        attachedFiles.push(file);
    }
    updateAttachmentsPreview();
}

// Met à jour l'interface avec la liste des fichiers
function updateAttachmentsPreview() {
    const previewContainer = document.getElementById('alfred-attachments-preview');
    previewContainer.innerHTML = '';
    attachedFiles.forEach((file, index) => {
        const item = document.createElement('div');
        item.className = 'attachment-item';
        item.innerHTML = `<span>${file.name}</span><button onclick="removeFile(${index})">×</button>`;
        previewContainer.appendChild(item);
    });
}

// Retire un fichier de la liste
function removeFile(index) {
    attachedFiles.splice(index, 1);
    updateAttachmentsPreview();
}

// Fonction utilitaire globale pour sécuriser l'affichage HTML
function escapeHTML(str) {
    if (typeof str !== 'string') return str || '';
    const p = document.createElement("p");
    p.appendChild(document.createTextNode(str));
    return p.innerHTML;
}

// ========================================
// 4. LOGIQUE DE CONNEXION ET DÉMARRAGE
// ========================================

// Fonction pour le login Invité
function handleGuestLogin() {
    sessionStorage.removeItem('userEmail');
    currentUserEmail = null;
    unlockApp(true); // true indique le mode invité
}


async function handleLogin() {
    const emailInput = document.getElementById('email');
    const passwordInput = document.getElementById('password');
    const loginBtn = document.getElementById('login-btn');
    const guestBtn = document.getElementById('guest-btn');
    const resendBtn = document.getElementById('resend-btn');
    const originalBtnText = loginBtn.textContent;

    // Réinitialise l'affichage des boutons au cas où ils auraient été modifiés
    loginBtn.style.display = 'block';
    guestBtn.style.display = 'block';
    resendBtn.style.display = 'none';

    loginBtn.disabled = true;
    loginBtn.textContent = '...';

    try {
        const response = await fetch('/api/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email: emailInput.value,
                password: passwordInput.value
            })
        });
        const result = await response.json();

        if (result.success) {
	   currentUserEmail = emailInput.value;
           sessionStorage.setItem('userEmail', currentUserEmail);
           unlockApp();
        } else {
            // Afficher le bon message d'erreur en fonction de la réponse du serveur
            if (result.message && result.message.includes('not verified')) {
                document.getElementById('login-error-message').textContent = alfred_TRANSLATIONS[loginLanguage].login.errorNotVerified;
                loginBtn.style.display = 'none'; // Masquer le bouton de connexion
                guestBtn.style.display = 'none'; // Masquer le bouton invité
                resendBtn.style.display = 'block'; // Afficher le bouton de renvoi
            } else {
                document.getElementById('login-error-message').textContent = alfred_TRANSLATIONS[loginLanguage].login.error;
            }
        }
    } catch (err) {
        alert("Erreur de communication avec le serveur: " + err.message);
    } finally {
        loginBtn.disabled = false;
        loginBtn.textContent = originalBtnText;
    }
}

/**
 * Gère la déconnexion de l'utilisateur.
 */
function handleLogout() {
    // Vide l'e-mail de la session du navigateur
    sessionStorage.removeItem('userEmail');
    
    // Vide la variable globale au cas où
    currentUserEmail = null;
    
    // Recharge la page pour retourner à l'écran de connexion.
    location.reload();
}

async function handleResend() {
    const emailInput = document.getElementById('email');
    const email = emailInput.value;
    if (!email) {
        alert("Veuillez laisser l'adresse e-mail dans le champ pour le renvoi.");
        return;
    }

    const resendBtn = document.getElementById('resend-btn');
    resendBtn.disabled = true;
    resendBtn.textContent = '...';

    try {
        const response = await fetch('/api/resend-verification', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email })
        });

        const result = await response.json();
        alert(result.message); // Affiche "E-mail de vérification renvoyé..."

        // Réinitialiser l'interface
        document.getElementById('login-btn').style.display = 'block';
        document.getElementById('guest-btn').style.display = 'block';
        resendBtn.style.display = 'none';
        document.getElementById('login-error-message').textContent = '';

    } catch (error) {
        if (error && error.name === 'AbortError') {
            hidealfredTyping();
            setLocalQueryProcessing(false);
            return;
        }
        alert("Erreur de communication avec le serveur.");
    } finally {
        resendBtn.disabled = false;
        // On remet le texte original via la fonction de traduction
        updateUIText(loginLanguage);
    }
}

async function handleRegister() {
    const email = document.getElementById('register-email').value;
    const password = document.getElementById('register-password').value;
    const confirmPassword = document.getElementById('register-confirm-password').value;
    const errorMsgEl = document.getElementById('register-error-message');
    const t = alfred_TRANSLATIONS[loginLanguage].register;

    // Vider le message d'erreur précédent
    errorMsgEl.textContent = '';

    // Validation côté client
    if (password !== confirmPassword) {
        errorMsgEl.textContent = t.errorMatch;
        return;
    }

    const registerBtn = document.getElementById('register-btn');
    registerBtn.disabled = true;

    try {
        const response = await fetch('/api/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password })
        });

        if (response.ok) {
            const result = await response.json();
            alert(result.message); // Affiche le message du serveur ("Veuillez vérifier...")
            showLoginModal();
        } else if (response.status === 409) {
            errorMsgEl.textContent = t.errorExists;
        } else {
            errorMsgEl.textContent = t.errorServer;
        }
    } catch (error) {
        errorMsgEl.textContent = t.errorServer;
    } finally {
        registerBtn.disabled = false;
    }
}


function showLoginScreen() {
    document.getElementById('login-overlay').classList.add('visible');
    document.getElementById('main-app-container').classList.add('blurred');
    setLoginLanguage('fr');
    document.getElementById('email').focus();
    showLoginModal();
}

function showLoginModal(e) {
    if (e) e.preventDefault();
    document.getElementById('register-modal').style.display = 'none';
    document.getElementById('login-modal').style.display = 'flex';
    document.getElementById('login-error-message').textContent = '';
    document.getElementById('email').focus();
}

function showRegisterModal(e) {
    if (e) e.preventDefault();
    document.getElementById('login-modal').style.display = 'none';
    document.getElementById('register-modal').style.display = 'flex';
    document.getElementById('register-error-message').textContent = '';
    document.getElementById('register-email').focus();
}

function unlockApp(isGuest = false) {
    document.getElementById('login-overlay').classList.remove('visible');
    document.getElementById('main-app-container').classList.remove('blurred');
    showSection('section-alfred', 'btn6');

    const historySwitcher = document.getElementById('conversation-switcher');

    if (isGuest) {
        document.getElementById('guest-mode-indicator').style.display = 'inline';
        historySwitcher.style.display = 'none'; // On cache le menu pour l'invité
    } else {
        document.getElementById('guest-mode-indicator').style.display = 'none';
        historySwitcher.style.display = 'block'; // On montre le menu pour l'utilisateur connecté
        loadConversationHistory(); // On charge son historique
    }
    startNewConversation(); // On commence toujours par une nouvelle conversation
}


// ========================================
// 5. LOGIQUE DE L'APPLICATION
// ========================================

// Variable pour s'assurer que les nouvelles ne sont chargées qu'une seule fois
let newsLoaded = false;

function showSection(sectionId, buttonId) {
    document.querySelectorAll('.service-section').forEach(s => s.classList.remove('active'));
    document.querySelectorAll('.nav-button').forEach(b => b.classList.remove('active'));

    const activeSection = document.getElementById(sectionId);
    if (activeSection) activeSection.classList.add('active');
    
    const activeButton = document.getElementById(buttonId);
    if (activeButton) activeButton.classList.add('active');

    // DÉCLENCHEUR DE CHARGEMENT
    if (sectionId === 'section-news' && !newsLoaded) {
        loadNews();
        newsLoaded = true; // Empêche les chargements multiples
    }
}

async function refreshAllData() {
    const refreshBtn = document.querySelector('.refresh-btn');
    if (refreshBtn) refreshBtn.classList.add('refreshing');

    try {
        const response = await fetch('/api/initial-data');
        if (!response.ok) throw new Error(`Erreur HTTP: ${response.status}`);

        const data = await response.json();
        console.log("Données initiales chargées:", data);

        // --- PARTIE 1 : PEUPLEMENT DES LIENS ---
        const linkCategories = {
            'HOME': 'home-links',
            'Météo': 'meteo-links',
            'ESRA': 'esra-links',
            'Archives': 'archives-links'
        };

        for (const categoryName in linkCategories) {
            const containerId = linkCategories[categoryName];
            const container = document.getElementById(containerId);
            const categoryData = data.links.categories[categoryName];

            if (container && categoryData && categoryData.items) {
                container.innerHTML = categoryData.items.map(item => {
                    if (item.type === 'title') {
                        return `<div class="category-title">${item.name}</div>`;
                    }
                    return `<div class="item"><a href="${item.url}" target="_blank">${item.name}</a></div>`;
                }).join('');
            }
        }
        
        // --- PARTIE 2 : PEUPLEMENT DES MESSAGES ---
        const messageCategories = {
            'home': 'home-messages',
            'meteo': 'meteo-messages',
            'esra': 'esra-messages',
            'archives': 'archives-messages'
        };

        for (const categoryKey in messageCategories) {
            const containerId = messageCategories[categoryKey];
            const container = document.getElementById(containerId);

            if (container) {
                const serviceMessages = data.messages.filter(msg => msg.categories[categoryKey]);
                
                if (serviceMessages.length === 0) {
                    container.innerHTML = '<li><p>Aucun message pour cette section.</p></li>';
                } else {
                    container.innerHTML = serviceMessages.map(message => {
                        const priorityClass = `message-priority-${message.priority || 'low'}`;
                        return `<li class="${priorityClass}"><p>${message.text}</p></li>`;
                    }).join('');
                }
            }
        }

    } catch (error) {
        console.error("Erreur lors du chargement des données initiales:", error);
        // Afficher une erreur dans toutes les zones de chargement
        document.querySelectorAll('.loading').forEach(el => el.innerHTML = "Erreur de chargement.");
    } finally {
        if (refreshBtn) refreshBtn.classList.remove('refreshing');
        if (currentUserEmail && typeof loadConversationHistory === "function") {
            loadConversationHistory().catch(err => console.error("Erreur rechargement historique:", err));
        }
    }
}

async function loadNews() {
    const sectionNews = document.getElementById("section-news");
    const isNewsActive = Boolean(sectionNews && (sectionNews.classList.contains("active") || getComputedStyle(sectionNews).display !== "none"));
    const newsContainer = document.getElementById("actualites-dedie-container");
    if (!newsContainer) {
        console.error("Le conteneur #actualites-dedie-container est introuvable.");
        return;
    }
    newsContainer.style.display = isNewsActive ? "block" : "none";
    if (!isNewsActive) {
        return;
    }

    newsContainer.innerHTML = '<div class="loading">Chargement des actualités...</div>';
    try {
        const response = await fetch('/api/news');
        const data = await response.json();

        if (data.success && data.articles) {
            newsContainer.innerHTML = '';

            data.articles.forEach(article => {
                const articleElement = document.createElement('div');
                articleElement.className = 'news-item';

                articleElement.innerHTML = `
                    <a href="${article.url}" target="_blank">
                        ${article.imageUrl ? `<img src="${article.imageUrl}" alt="Image de l'article'">` : ""}
                        <div class="news-text-content">
                            <strong>${article.title}</strong>
                            <p>${article.description || ''}</p>
                        </div>
                    </a>
                `;
                newsContainer.appendChild(articleElement);
            });
        } else {
            newsContainer.innerHTML = `<div class="error">Erreur: ${data.message || 'Impossible de charger les actualités.'}</div>`;
        }
    } catch(error) {
        console.error('Erreur chargement nouvelles:', error);
        newsContainer.innerHTML = `<div class="error">Erreur de connexion au service de nouvelles.</div>`;
    }
}

function setLanguage(lang, type) {
    if (type === 'alfred') {
        alfredLanguage = lang;
        document.querySelectorAll('.alfred-lang-btn').forEach(btn => btn.classList.toggle('active', btn.textContent.toLowerCase() === lang));
    } else if (type === 'login') {
        loginLanguage = lang;
        document.querySelectorAll('.login-lang-btn').forEach(btn => btn.classList.toggle('active', btn.textContent.toLowerCase() === lang));
    }
    updateUIText(lang);
}

function setalfredLanguage(lang) { setLanguage(lang, 'alfred'); }
function setLoginLanguage(lang) { setLanguage(lang, 'login'); }

function updateUIText(lang) {
    const t = alfred_TRANSLATIONS[lang];
    if (!t) return;

    // Texte principal
    document.querySelector('#alfred-welcome-title').textContent = t.welcome.title;
    document.querySelector('#alfred-welcome-instruction').textContent = t.welcome.subtitle;
    document.querySelector('#alfred-message-input').placeholder = t.input.placeholder;
    document.querySelector('#alfred-footer-feedback').textContent = t.footer.feedback;
    document.querySelector('#alfred-footer-add-number').textContent = t.footer.addNumber;

    // Modale de connexion
    document.querySelector('#label-email').textContent = t.login.username;
    document.querySelector('#label-password').textContent = t.login.password;
    document.querySelector('#login-btn').textContent = t.login.loginButton;
    document.querySelector('#resend-btn').textContent = t.login.resendButton;
    document.querySelector('#guest-btn').textContent = t.login.guestButton;
    document.querySelector('#assistance-link').textContent = t.login.assistance;
    document.querySelector('#register-link').textContent = t.login.registerLink;
    document.querySelector('#back-to-login-link').textContent = t.login.backToLoginLink;

    // Modale d'enregistrement
    document.querySelector('#register-title').textContent = t.register.title;
    document.querySelector('#label-register-email').textContent = t.register.username;
    document.querySelector('#label-register-password').textContent = t.register.password;
    document.querySelector('#label-register-confirm').textContent = t.register.confirm;
    document.querySelector('#register-btn').textContent = t.register.registerButton;

    // Menu alfred
    document.querySelector('#alfredMenuTitle').textContent = t.alfredMenu.title;
    document.querySelector('#alfredMenuInstructions').textContent = t.alfredMenu.instructions;
    document.querySelector('#alfredApplyBtn').textContent = t.alfredMenu.apply;
    document.querySelector('#alfredCancelBtn').textContent = t.alfredMenu.cancel;
    updateAllModelStatuses();
}


function updateAllModelStatuses() {
    const t = alfred_TRANSLATIONS[alfredLanguage];
    if (!t) return;
    document.querySelectorAll('.alfred-model-item').forEach(item => {
        const statusEl = item.querySelector('.model-status');
        if (statusEl) {
            if (item.classList.contains('active')) {
                statusEl.textContent = t.alfredMenu.statusCurrent;
            } else if (item.classList.contains('disabled')) {
                statusEl.textContent = t.alfredMenu.statusLocked;
            } else {
                statusEl.textContent = t.alfredMenu.statusAvailable;
            }
        }
    });
}

  // Fonction utilitaire pour redimensionner le Text-Area
    function autoResizeTextarea(textarea) {
        // La hauteur maximale doit correspondre à celle définie dans le CSS
        const maxHeight = 120; 

        // On réinitialise et on cache la barre le temps du calcul
        textarea.style.height = 'auto';
        textarea.style.overflowY = 'hidden';

        // On calcule la nouvelle hauteur nécessaire
        const newHeight = textarea.scrollHeight;

        if (newHeight > maxHeight) {
            // Si le contenu dépasse la hauteur max
            textarea.style.height = maxHeight + 'px';
            textarea.style.overflowY = 'auto'; // On affiche la barre de défilement
        } else {
            // Si le contenu ne dépasse pas
            textarea.style.height = newHeight + 'px';
            // On s'assure que la barre reste cachée
        }
    }


// ========================================
// 6. LOGIQUE DU alfred (CHAT)
// ========================================

/**
 * Intercepte et masque les blocs JSON générés par l'IA pour déclencher les modales d'action.
 */
function processSpecialJsonResponse(fullText, messageElement) {
    const jsonMatch = fullText.match(/\{[\s\S]*"type"\s*:\s*"(file_generation_offer|image_generation_request)"[\s\S]*\}/);
    
    if (jsonMatch) {
        try {
            const jsonStr = jsonMatch[0];
            const jsonData = JSON.parse(jsonStr);
            const cleanText = fullText.replace(jsonMatch[0], '').trim();

            // 1. Mettre à jour la bulle de chat avec uniquement le texte propre
            if (messageElement) {
                messageElement.innerHTML = formatalfredResponse(cleanText);
            }

            // 2. Déclencher le bloc de confirmation de fichier
            if (jsonData.type === 'file_generation_offer') {
                pendingFileContent = jsonData.file_content;
                const questionEl = document.getElementById('file-confirmation-question');
                const areaEl = document.getElementById('file-confirmation-area');
                
                if (questionEl && areaEl) {
                    questionEl.textContent = jsonData.question || "Souhaitez-vous générer ce fichier ?";
                    areaEl.style.display = 'block';
                    areaEl.scrollIntoView({ behavior: 'smooth', block: 'end' });
                }
            }
            return true;
        } catch (e) {
            console.error("Erreur lors de l'interception du JSON :", e);
        }
    }
    return false;
}

// Génère la réponse de alfred
/**
 * Met en forme la réponse textuelle finale d'Alfred après le streaming.
 * (Basé sur la logique de l'ancienne fonction addalfredMessage)
 * @param {string} message - Le texte brut complet.
 * @returns {string} - Le HTML formaté.
 */

function renderAlfredMarkdown(message) {
    if (typeof message !== 'string') return '';
    const codeBlocks = [];

    // 1. Extraire et protéger les blocs de code multilignes
    let text = message.replace(/```([a-zA-Z0-9_+-]+)?[ \t]*\r?\n?([\s\S]*?)```/g, (match, lang, code) => {
        const cleanLang = (lang || "").trim();
        const cleanCode = code.replace(/^\r?\n+|\r?\n+$/g, "");
        const langAttr = cleanLang ? ` data-lang="${escapeHTML(cleanLang)}"` : "";
        const clsAttr = cleanLang ? ` class="language-${escapeHTML(cleanLang.toLowerCase())}"` : "";
        const htmlBlock = `<pre${langAttr}><code${clsAttr}>${escapeHTML(cleanCode)}</code></pre>`;
        const token = `@@CODEBLOCK_${codeBlocks.length}@@`;
        codeBlocks.push(htmlBlock);
        return token;
    });

    // 2. Transformer les titres Markdown (# à ####) en début de ligne
    text = text.replace(/^(#{1,4})\s+(.+)$/gm, (match, hashes, title) => {
        const level = Math.min(hashes.length + 1, 5);
        return `<h${level} class="alfred-md-heading" style="margin:12px 0 6px 0;font-weight:700;color:#f8fafc;font-size:${level === 2 ? '1.15em' : level === 3 ? '1.05em' : '0.98em'};">${title.trim()}</h${level}>`;
    });

    // 3. Transformer le code en ligne (`...`) et le gras (**...**)
    text = text
        .replace(/`([^`\n]+)`/g, '<code style="background:rgba(15,23,42,0.75);color:#7dd3fc;padding:1px 5px;border-radius:4px;font-size:0.9em;">$1</code>')
        .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
        .replace(/\n/g, '<br>');

    // 4. Nettoyer les <br> superflus autour des titres et réinjecter les blocs de code
    text = text
        .replace(/(<\/h[2-5]>)<br>/g, '$1')
        .replace(/<br>(<h[2-5]\b)/g, '$1');

    codeBlocks.forEach((block, i) => {
        text = text.replace(new RegExp(`(<br>)?@@CODEBLOCK_${i}@@(<br>)?`, 'g'), block);
    });

    return text;
}

function formatalfredResponse(message) {
    return renderAlfredMarkdown(message);
}

/**
 * Envoie un message utilisateur : l'affiche immédiatement et l'ajoute à la file d'attente.
 */
function sendalfredMessage() {
    const input = document.getElementById('alfred-message-input');
    const message = input.value.trim();
   
    if (!message && attachedFiles.length === 0) {
        return;
    }

    originalUserPrompt = message;
   
    // 1. Affichage IMMÉDIAT de la bulle utilisateur à droite et capture de sa référence DOM
    let userMsgEl = null;
    if (message) {
        const msgBox = document.getElementById("alfred-messages");
        const existingBubble = window._dedupeUserBubble ? window._dedupeUserBubble(msgBox, message) : null;
        userMsgEl = existingBubble || addalfredMessage(message, 'user');
    }

    // 2. Capture de la configuration et des pièces jointes
    const activeModel = document.querySelector('.alfred-model-item.active');
    let currentSheet = 'alfred - MajorDOM';
    if (activeModel) {
        currentSheet = activeModel.getAttribute('data-sheet');
    }
    window.selectedSheet = currentSheet;

    const queueItem = {
        prompt: message,
        language: alfredLanguage,
        selectedSheet: currentSheet,
        userEmail: currentUserEmail,
        conversation_id: currentConversationId,
        files: [...attachedFiles],
        userElement: userMsgEl // Référence pour l'insertion visuelle séquentielle
    };

    // 3. Réinitialisation du champ texte et de la zone de pièces jointes
    input.value = '';
    autoResizeTextarea(input);
    attachedFiles = [];
    updateAttachmentsPreview();

    // 4. Ajout à la file et déclenchement du traitement
    messageQueue.push(queueItem);
    processNextMessageInQueue();
}

/**
 * Traite les requêtes de la file une par une de manière séquentielle (FIFO).
 */
function syncDockTargetFromStream(nodeName) {
    if (!isProcessingQuery) return;
    const normalized = String(nodeName || "").toLowerCase().trim();
    if (!normalized || window._alfredTargetNode === normalized) return;
    window._alfredTargetNode = normalized;
    window.dispatchEvent(new CustomEvent("alfred:query-state", {
        detail: { processing: true, target_node: normalized }
    }));
}

async function processNextMessageInQueue() {
    if (isProcessingQuery || messageQueue.length === 0) {
        return;
    }

    setLocalQueryProcessing(true);
    const currentItem = messageQueue.shift();

    // Positionner le spinner directement sous la bulle de la question en cours d'analyse
    showalfredTyping("Connexion...", currentItem.userElement);

    const formData = new FormData();
    formData.append('prompt', currentItem.prompt);
    formData.append('language', currentItem.language);
    formData.append('selectedSheet', currentItem.selectedSheet);
   
    if (currentItem.userEmail) {
        formData.append('userEmail', currentItem.userEmail);
    }
   
    const resolvedConvoId = currentItem.conversation_id || (typeof currentConversationId !== "undefined" && currentConversationId) || (document.getElementById("conversation-switcher")?.value || "");
    if (resolvedConvoId) {
        currentItem.conversation_id = resolvedConvoId;
        formData.append('conversation_id', resolvedConvoId);
    }

    currentItem.files.forEach(file => {
        formData.append('files', file);
    });

    let assistantMessageElement = null;
    let fullResponseText = '';
    let isFirstToken = true;
    const holdController = new AbortController();
    const rerunItem = (updatedPrompt, targetMsgEl, holdId) => {
        const nextItem = {
            ...currentItem,
            prompt: updatedPrompt,
            userElement: targetMsgEl || currentItem.userElement,
            _heldMsgId: holdId
        };
        messageQueue.unshift(nextItem);
        setLocalQueryProcessing(false);
        processNextMessageInQueue();
    };
    const activeHoldId = (currentItem.userElement && !currentItem._heldMsgId)
        ? attachHoldOnControl(currentItem.userElement, currentItem.prompt, rerunItem)
        : (currentItem._heldMsgId || null);
    if (activeHoldId) {
        window._holdOnControllers.set(activeHoldId, holdController);
    }

    try {
        const response = await fetch('/api/query', {
            method: 'POST',
            body: formData,
        signal: holdController.signal
    });

        if (!response.ok) {
            throw new Error(`Erreur HTTP: ${response.status}`);
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';

        while (true) {
            const { value, done } = await reader.read();

            if (done) {
                hidealfredTyping(); // Désactive la roulette à la fin du flux
                if (!fullResponseText || !fullResponseText.trim()) {
                    const msg = "Aucune réponse reçue du serveur pour ce message.";
                    if (!assistantMessageElement) {
                        assistantMessageElement = addalfredMessage(msg, 'assistant', currentItem.userElement);
                    } else {
                        const bodyEl = assistantMessageElement.querySelector('.message-body') || assistantMessageElement;
                        if (!bodyEl.textContent.trim()) bodyEl.textContent = msg;
                    }
                }
                if (assistantMessageElement) {
                    const bodyEl = assistantMessageElement.querySelector('.message-body') || assistantMessageElement;
                    const isSpecialJson = processSpecialJsonResponse(fullResponseText, assistantMessageElement);
                    
                    if (!isSpecialJson) {
                        const formattedHtml = formatalfredResponse(fullResponseText);
                        bodyEl.innerHTML = formattedHtml;
                    }
                    assistantMessageElement.scrollIntoView({ behavior: 'smooth', block: 'end' });
                }
                break; 
            }

            buffer += decoder.decode(value, { stream: true });

            let boundary = buffer.indexOf('\n\n');
            while (boundary !== -1) {
                const messageStr = buffer.substring(0, boundary);
                buffer = buffer.substring(boundary + 2);

                if (messageStr.startsWith('data: ')) {
                    try {
                        const jsonString = messageStr.substring(6);
                        const data = JSON.parse(jsonString);

                        if (data.type === 'status_update') {
                            const explicitNode = data.target_node || data.node || "";
                            const inferredNode = /rx\s*580|pc gamer|rédaction|synthèse|coder|qwen/i.test(String(data.content || "")) ? "rx580" : "gervais";
                            syncDockTargetFromStream(explicitNode || inferredNode);
                            showalfredTyping(data.content, currentItem.userElement);
                        }
                        else if (data.type === 'debug') {
                            syncDockTargetFromStream(data.target_node || data.node || "gervais");
                            if (isFirstToken) {
                                assistantMessageElement = addalfredMessage("", 'assistant', currentItem.userElement);
                                assistantMessageElement.innerHTML = `<div class="debug-accordion-slot"></div><div class="message-body"></div>`;
                                isFirstToken = false;
                            }
                            
                            const debugSlot = assistantMessageElement.querySelector('.debug-accordion-slot');
                            if (debugSlot) debugSlot.style.display = 'none';
                            let debugAccordion = debugSlot ? debugSlot.querySelector('.debug-accordion') : null;
                            if (!debugAccordion && debugSlot) {
                                debugAccordion = document.createElement('details');
                                debugAccordion.className = 'debug-accordion';
                                debugAccordion.style.display = 'none';
                                debugAccordion.innerHTML = `<summary>Inspecter le pipeline (Gervais / RAG / Web)</summary><div class="debug-content"></div>`;
                                debugSlot.appendChild(debugAccordion);
                            }
                            const stepTitle = String((data && data.title) || 'pipeline');
                            const stepText = String((data && data.content) || '');
                            if (window.AlfredEphemeralLog) {
                                window.AlfredEphemeralLog.record({ stage: 'pipeline', summary: stepTitle, detail: stepText });
                            }
                            const debugContent = debugAccordion ? debugAccordion.querySelector('.debug-content') : null;
                            let stepDiv = null;
                            if (debugContent) {
                                stepDiv = document.createElement('div');
                                stepDiv.className = 'debug-step';
                                stepDiv.innerHTML = `<strong>${escapeHTML(stepTitle)}</strong><pre>${escapeHTML(stepText)}</pre>`;
                                debugContent.appendChild(stepDiv);
                            }
                            const copyBtn = document.createElement("button");
                            copyBtn.type = "button";
                            copyBtn.className = "debug-copy-btn";
                            copyBtn.textContent = "Copier";
                            copyBtn.addEventListener("click", async () => {
                                const textToCopy = String(data.content || "");
                                try {
                                    if (navigator.clipboard && navigator.clipboard.writeText) {
                                        await navigator.clipboard.writeText(textToCopy);
                                    } else {
                                        const ta = document.createElement("textarea");
                                        ta.value = textToCopy;
                                        ta.style.position = "fixed";
                                        ta.style.opacity = "0";
                                        document.body.appendChild(ta);
                                        ta.select();
                                        document.execCommand("copy");
                                        ta.remove();
                                    }
                                    copyBtn.textContent = "Copié ✓";
                                    setTimeout(() => { copyBtn.textContent = "Copier"; }, 1500);
                                } catch (_) {
                                    copyBtn.textContent = "Erreur";
                                    setTimeout(() => { copyBtn.textContent = "Copier"; }, 1500);
                                }
                            });
                            if (stepDiv) stepDiv.appendChild(copyBtn);
                        }
                        else if (data.type === 'token' && data.content) {
                            syncDockTargetFromStream(data.target_node || data.node || "rx580");
                            hidealfredTyping(); // Masque la roulette dès que le texte commence à s'afficher
                            if (isFirstToken) {
                                assistantMessageElement = addalfredMessage("", 'assistant', currentItem.userElement);
                                assistantMessageElement.innerHTML = `<div class="debug-accordion-slot"></div><div class="message-body"></div>`;
                                isFirstToken = false;
                            }

                            fullResponseText += data.content;
                            const bodyEl = assistantMessageElement.querySelector('.message-body');
                            const textNode = document.createTextNode(data.content);
                            bodyEl.appendChild(textNode);
                            assistantMessageElement.scrollIntoView({ behavior: 'smooth', block: 'end' });
                        }
                        else if (data.type === 'error') {
                            hidealfredTyping();
                            addalfredMessage(`<strong style="color: red;">Erreur: ${data.content}</strong>`, 'assistant', currentItem.userElement);
                        }
                        else if (data.type === 'conversation_id' && data.id) {
                            if (!currentConversationId || String(currentConversationId) !== String(data.id)) {
                                currentConversationId = data.id;
                                if (typeof loadConversationHistory === "function") {
                                    loadConversationHistory();
                                }
                            }
                        }
                    } catch (e) {
                        console.error("Erreur de parsing du message SSE:", e, messageStr);
                    }
                }
                boundary = buffer.indexOf('\n\n');
            }
        }

    } catch (error) {
        hidealfredTyping();
        if (!(error && error.name === 'AbortError')) {
            console.error("Erreur traitement requête SSE:", error);
            if (!fullResponseText || !fullResponseText.trim()) {
                addalfredMessage(`Erreur d'affichage de la réponse : ${error && error.message ? error.message : "flux interrompu"}`, 'assistant', currentItem.userElement);
            }
        }
        if (error && error.name === 'AbortError') {
            setLocalQueryProcessing(false);
            if (messageQueue.length > 0) {
                processNextMessageInQueue();
            }
            return;
        }
    } finally {
        setLocalQueryProcessing(false);
        if (currentUserEmail && typeof loadConversationHistory === "function") {
            loadConversationHistory().catch(() => {});
        }
        processNextMessageInQueue();
    }
}

// Fonction pour ajouter une image au chat

window._holdOnControllers = window._holdOnControllers || new Map();

function attachHoldOnControl(msgEl, initialPrompt, runQueryFn) {
    if (!msgEl || typeof runQueryFn !== "function") return;
    const msgId = "hold_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7);
    const bar = document.createElement("div");
    bar.className = "hold-on-bar";
    bar.style.cssText = "margin-top:6px;display:flex;gap:8px;align-items:center;font-size:0.78rem;";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "⏸ Hold on…";
    btn.style.cssText = "padding:3px 9px;border-radius:999px;border:1px solid rgba(251,191,36,0.5);background:rgba(120,53,15,0.35);color:#fde68a;cursor:pointer;";

    const statusSpan = document.createElement("span");
    statusSpan.style.cssText = "color:#cbd5e1;font-size:0.75rem;";

    bar.appendChild(btn);
    bar.appendChild(statusSpan);
    msgEl.appendChild(bar);

    let currentPrompt = initialPrompt;
    let isHeld = false;

    const expireTimer = setTimeout(() => {
        if (!isHeld && btn.isConnected) {
            btn.remove();
            statusSpan.remove();
        }
    }, 7000);

    btn.addEventListener("click", () => {
        clearTimeout(expireTimer);
        if (isHeld) return;
        isHeld = true;
        const ctrl = window._holdOnControllers.get(msgId);
        if (ctrl) {
            try { ctrl.abort(); } catch (_) {}
            window._holdOnControllers.delete(msgId);
        }
        btn.style.display = "none";
        statusSpan.textContent = "En pause — modifiez la requête (relance auto si modifiée)";

        const editorWrap = document.createElement("div");
        editorWrap.style.cssText = "margin-top:6px;display:flex;flex-direction:column;gap:6px;";

        const ta = document.createElement("textarea");
        ta.value = currentPrompt;
        ta.rows = Math.min(6, Math.max(2, currentPrompt.split("\n").length + 1));
        ta.style.cssText = "width:100%;box-sizing:border-box;padding:8px;border-radius:8px;border:1px solid #64748b;background:#0f172a;color:#f8fafc;font-size:0.88rem;";

        const actions = document.createElement("div");
        actions.style.cssText = "display:flex;gap:8px;justify-content:flex-end;";

        const saveBtn = document.createElement("button");
        saveBtn.type = "button";
        saveBtn.textContent = "↻ Relancer si modifié";
        saveBtn.style.cssText = "padding:4px 10px;border-radius:8px;border:1px solid #34d399;background:#065f46;color:#ecfdf5;cursor:pointer;font-size:0.8rem;";

        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.textContent = "Reprendre";
        cancelBtn.style.cssText = "padding:4px 10px;border-radius:8px;border:1px solid #475569;background:#1e293b;color:#e2e8f0;cursor:pointer;font-size:0.8rem;";

        const commitEdit = (forceResumeIfUnchanged) => {
            const updated = ta.value.trim();
            editorWrap.remove();
            btn.remove();
            if (!updated) {
                statusSpan.textContent = "Requête annulée (vide)";
                return;
            }
            const changed = updated !== currentPrompt.trim();
            currentPrompt = updated;
            const textNode = msgEl.querySelector(".user-message-text") || msgEl.firstChild;
            if (textNode && textNode.nodeType === Node.TEXT_NODE) {
                textNode.textContent = updated;
            } else if (msgEl.querySelector(".user-message-text")) {
                msgEl.querySelector(".user-message-text").textContent = updated;
            }
            if (changed) {
                statusSpan.textContent = "✎ Modifiée";
                runQueryFn(updated, msgEl, msgId);
            } else if (forceResumeIfUnchanged) {
                statusSpan.textContent = "";
                runQueryFn(currentPrompt, msgEl, msgId);
            }
        };

        saveBtn.addEventListener("click", () => commitEdit(true));
        cancelBtn.addEventListener("click", () => commitEdit(true));
        ta.addEventListener("keydown", (ev) => {
            if (ev.key === "Enter" && !ev.shiftKey) {
                ev.preventDefault();
                commitEdit(true);
            }
        });

        actions.appendChild(cancelBtn);
        actions.appendChild(saveBtn);
        editorWrap.appendChild(ta);
        editorWrap.appendChild(actions);
        msgEl.appendChild(editorWrap);
        ta.focus();
    });

    return msgId;
}


window._dedupeUserBubble = function(container, text) {
    if (!container || !text) return null;
    const norm = String(text).replace(/\s+/g, " ").trim();
    const bubbles = container.querySelectorAll(".alfred-message, .message, .chat-message");
    for (let i = bubbles.length - 1; i >= 0; i--) {
        const el = bubbles[i];
        if (el.classList.contains("assistant") || el.classList.contains("bot")) continue;
        const bText = (el.textContent || "").replace(/\s+/g, " ").trim();
        if (bText === norm) return el;
    }
    return null;
};

function addalfredMessage(message, type, targetAfterElement = null) {
    if (typeof message !== 'string') return;

    const messagesContainer = document.getElementById('alfred-messages');
    if (messagesContainer) {
        const normNew = message.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
        const existingMsgs = messagesContainer.querySelectorAll(".alfred-message");
        for (let i = existingMsgs.length - 1; i >= Math.max(0, existingMsgs.length - 6); i--) {
            const el = existingMsgs[i];
            if (!el || !el.classList.contains(type)) continue;
            const clone = el.cloneNode(true);
            clone.querySelectorAll("button, .hold-on-btn, .hold-on-bar").forEach(n => n.remove());
            const normExisting = (clone.textContent || "").replace(/\s+/g, " ").trim();
            if (normNew && normNew === normExisting) {
                return el;
            }
        }
    }
    const chatArea = document.querySelector('.alfred-chat-area');

    if (chatArea.classList.contains('initial')) {
        chatArea.classList.remove('initial');
        chatArea.classList.add('conversation');
    }

    const messageElement = document.createElement('div');
    messageElement.className = `alfred-message ${type}`;
    const isAssistantResponse = type === 'assistant';
    const plainText = message.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (isAssistantResponse && plainText.length > 0 && !message.includes('<a ')) {
        if (!alfredShouldUseTypewriter()) {
            messageElement.innerHTML = renderAlfredMarkdown(message);
        } else {
            messageElement.textContent = '';
            let idx = 0;
            const stepChars = Math.max(1, Math.ceil(plainText.length / 90));
            const typeTimer = setInterval(() => {
                if (!messageElement.isConnected) {
                    clearInterval(typeTimer);
                    return;
                }
                idx = Math.min(plainText.length, idx + stepChars);
                messageElement.textContent = plainText.slice(0, idx);
                if (idx >= plainText.length) {
                    clearInterval(typeTimer);
                    messageElement.innerHTML = renderAlfredMarkdown(message);
                }
            }, 18);
        }
    } else {
        messageElement.innerHTML = renderAlfredMarkdown(message);
    }

    // Placement ciblé : juste après la question concernée si elle est spécifiée, sinon au bas du chat
    if (targetAfterElement && targetAfterElement.parentNode === messagesContainer) {
        targetAfterElement.after(messageElement);
    } else {
        messagesContainer.appendChild(messageElement);
    }

    messageElement.scrollIntoView({ behavior: 'smooth', block: 'end' });
    return messageElement;
}

// FONCTIONS POUR LA GESTION DE FICHIERS
function hideFileConfirmation() {
    document.getElementById('file-confirmation-area').style.display = 'none';
    pendingFileContent = null;
}

async function confirmFileGeneration() {
    if (!pendingFileContent) return;
    
    showalfredTyping();
    const contentToSave = pendingFileContent;
    hideFileConfirmation();

    try {
        const response = await fetch('/api/generate-file', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content: contentToSave })
        });
        const result = await response.json();
        hidealfredTyping();

        if (result.success) {
            const fileUrl = result.url;
            const message = `✅ Votre fichier a été généré avec succès.<br>
                             <a href="${fileUrl}" target="_blank" style="color: var(--vert-accent);">Ouvrir le fichier</a> | 
                             <a href="${fileUrl}" download="alfred-response.txt" style="color: var(--vert-accent);">Télécharger le fichier</a>`;
            addalfredMessage(message, 'assistant');
        } else {
            addalfredMessage(`❌ Erreur lors de la génération du fichier : ${result.message}`, 'assistant');
        }
    } catch (error) {
        hidealfredTyping();
        addalfredMessage(`❌ Erreur de communication lors de la génération du fichier.`, 'assistant');
    }
}

function cancelFileGeneration() {
    if (!pendingFileContent) return;
    const truncatedContent = pendingFileContent.substring(0, 1500);
    addalfredMessage(`D'accord, voici le début de la réponse :<br><br>${truncatedContent}... (contenu tronqué)`, 'assistant');
    hideFileConfirmation();
}

function hideSearchConfirmation() {
    document.getElementById('search-confirmation-area').style.display = 'none';
    pendingSearchQuery = null;
    originalUserPrompt = '';
}

async function confirmInternetSearch() {
    if (!pendingSearchQuery) return;

    showalfredTyping();
    hideSearchConfirmation();

    try {
        const response = await fetch('/api/execute-search', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                original_prompt: originalUserPrompt,
                search_query: pendingSearchQuery
            })
        });
        if (!response.ok) throw new Error(`Erreur HTTP: ${response.status}`);

        const data = await response.json();
        hidealfredTyping();
        
        // On vérifie que la réponse finale existe avant de tenter de l'afficher
        if (data.final_response) {
            addalfredMessage(data.final_response, 'assistant');
        } else {
            // Message d'erreur si la réponse est mal formée
            // Erreur de finalisation journalisée sans polluer le chat
        }

    } catch (error) {
        hidealfredTyping();
        // Erreur de recherche journalisée sans polluer le chat
    }
}

/**
 * Affiche un message mot par mot dans un élément du DOM.
 * @param {HTMLElement} element - L'élément de message où afficher le texte.
 * @param {string} text - Le texte à afficher.
 * @param {function} callback - Une fonction à appeler une fois l'affichage terminé.
 */
function streamMessage(element, text, callback) {
    const words = text.split(' ');
    const startedAt = Date.now();
    let done = false;

    const finish = () => {
        if (done) return;
        done = true;
        clearInterval(intervalId);
        document.removeEventListener('visibilitychange', onVis);
        element.innerHTML = text.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>').replace(/\n/g, '<br>');
        element.scrollIntoView({ behavior: 'smooth', block: 'end' });
        if (callback) callback();
    };

    const onVis = () => {
        if (document.visibilityState === 'visible') finish();
    };
    document.addEventListener('visibilitychange', onVis);

    if (!alfredShouldUseTypewriter()) {
        finish();
    } else {
        element.innerHTML = "";
        const intervalId = setInterval(() => {
            if (document.hidden) return;
            const targetIndex = Math.min(words.length, Math.floor((Date.now() - startedAt) / 45) + 1);
            if (targetIndex < words.length) {
                element.textContent = words.slice(0, targetIndex).join(" ");
            } else {
                clearInterval(intervalId);
                finish();
            }
        }, 60);
    }
}

// Rafraichit la conversation
function startNewConversation() {
    currentConversationId = null;
    
    // Récupérer et préserver l'élément d'écriture avant de nettoyer le conteneur
    const typingEl = document.getElementById('alfred-typing');
    const messagesContainer = document.getElementById('alfred-messages');
    if (typingEl && typingEl.parentNode) {
        messagesContainer.parentNode.appendChild(typingEl);
    }

    messagesContainer.innerHTML = '';
    const chatArea = document.querySelector('.alfred-chat-area');
    chatArea.classList.remove('conversation');
    chatArea.classList.add('initial');
    
    const switcher = document.getElementById('conversation-switcher');
    if (switcher) {
        switcher.value = ''; 
    }
}


async function loadConversationHistory() {
    if (!currentUserEmail) return; // Ne rien faire pour les invités

    const response = await fetch(`/api/conversations?userEmail=${currentUserEmail}`, { credentials: 'include' });
    const conversations = await response.json();
    
    const switcher = document.getElementById('conversation-switcher');
    switcher.innerHTML = '<option value="" disabled selected>Historique</option>'; // Option par défaut
    
    // Auto-select latest conversation if none active
    if (!currentConversationId && conversations.length > 0 && typeof loadConversation === "function") {
        currentConversationId = conversations[0].id;
        loadConversation(currentConversationId);
    }

    conversations.forEach(convo => {
        const option = document.createElement('option');
        option.value = convo.id;
        option.textContent = convo.title;
        switcher.appendChild(option);
    });

    if (currentConversationId && !Array.from(switcher.options).some(o => String(o.value) === String(currentConversationId))) {
        const curOpt = document.createElement('option');
        curOpt.value = currentConversationId;
        curOpt.textContent = `Discussion ${String(currentConversationId).slice(0, 8)}…`;
        switcher.appendChild(curOpt);
    }
    if (currentConversationId) {
        switcher.value = String(currentConversationId);
    }
    switcher.style.display = 'block'; // On s'assure que le menu est visible
}

// 🛡️ RECONSTRUCTION AUTOMATIQUE : Recrée le spinner s'il a été effacé du DOM
function getOrCreateTypingElement() {
    let typingEl = document.getElementById('alfred-typing');
    if (!typingEl) {
        typingEl = document.createElement('div');
        typingEl.id = 'alfred-typing';
        typingEl.className = 'alfred-typing';
        typingEl.style.display = 'none';
        typingEl.innerHTML = `
            <div class="spinner"></div>
            <span id="alfred-typing-status">En train d'écrire...</span>
        `;
        const container = document.querySelector('.alfred-messages-container') || document.body;
        container.appendChild(typingEl);
    }
    return typingEl;
}

async function loadConversation(conversationId) {
    if (!conversationId) return;

    currentConversationId = conversationId;
    const messagesContainer = document.getElementById('alfred-messages');
    const typingEl = document.getElementById('alfred-typing');

    // 🛡️ PRÉSERVATION : Mettre le spinner à l'abri avant de vider le chat
    if (typingEl && typingEl.parentNode && messagesContainer) {
        messagesContainer.parentNode.appendChild(typingEl);
    }

    if (messagesContainer) {
        messagesContainer.innerHTML = '';
    }

    showalfredTyping("Chargement...");

    try {
        const response = await fetch(`/api/conversation/${conversationId}?userEmail=${currentUserEmail}`);
        const rawMessages = await response.json();
        if (currentConversationId !== conversationId) return;
        const messages = window._dedupeHistoryList ? window._dedupeHistoryList(rawMessages) : rawMessages;

        hidealfredTyping();

        const chatArea = document.querySelector('.alfred-chat-area');
        if (chatArea && chatArea.classList.contains('initial')) {
            chatArea.classList.remove('initial');
            chatArea.classList.add('conversation');
        }

        window._isLoadingConversation = true;
        try {
            messages.forEach(msg => {
                addalfredMessage(msg.content, msg.role);
            });
        } finally {
            window._isLoadingConversation = false;
        }
    } catch (error) {
        hidealfredTyping();
        console.error("Erreur lors du chargement de la conversation :", error);
    }
}

function showalfredTyping(statusText = null, targetAfterElement = null) {
    const typingEl = getOrCreateTypingElement();
    const cogDock = document.getElementById("cognition-dock");
    if (cogDock && cogDock.classList.contains("visible")) {
        typingEl.style.display = "none";
        return typingEl;
    }
    const statusEl = document.getElementById('alfred-typing-status');
    const messagesContainer = document.getElementById('alfred-messages');
    
    const t = alfred_TRANSLATIONS[alfredLanguage] || alfred_TRANSLATIONS['fr'];
    if (statusEl) {
        statusEl.textContent = statusText || t.input.typing;
    }

    const alreadyAttached = typingEl.parentNode === messagesContainer && typingEl.style.display !== "none";
    if (targetAfterElement && targetAfterElement.parentNode === messagesContainer) {
        if (typingEl.previousElementSibling !== targetAfterElement) {
            targetAfterElement.after(typingEl);
        }
    } else if (messagesContainer && !alreadyAttached) {
        messagesContainer.appendChild(typingEl);
    }
    
    typingEl.style.display = 'flex';
    typingEl.scrollIntoView({ behavior: 'smooth', block: 'end' });
}

function hidealfredTyping() {
    const typingEl = document.getElementById('alfred-typing');
    if (typingEl) {
        typingEl.style.display = 'none';
    }
}
// ========================================
// 7. GESTION DES MODALS
// ========================================

function selectalfredModal() {
    const currentActiveItem = document.querySelector(`.alfred-model-item[data-sheet="${window.selectedSheet}"]`);
    if (currentActiveItem) {
        document.querySelectorAll('.alfred-model-item').forEach(el => el.classList.remove('active'));
        currentActiveItem.classList.add('active');
    }
    updateAllModelStatuses();
    document.getElementById('alfredSelectOverlay').style.display = 'block';
    document.getElementById('alfredSelectModal').style.display = 'flex';
}

function closealfredSelectModal() {
    document.getElementById('alfredSelectOverlay').style.display = 'none';
    document.getElementById('alfredSelectModal').style.display = 'none';
}

function applyalfredSelection() {
    const activeModel = document.querySelector('.alfred-model-item.active');

    if (activeModel) {
        const sheetName = activeModel.getAttribute('data-sheet');
        const modelName = activeModel.querySelector('h4').textContent;
        window.selectedSheet = sheetName;

        document.getElementById('alfredModelTitle').textContent = modelName;

        const t = alfred_TRANSLATIONS[alfredLanguage].alfredMenu;
        const confirmationText = t.selectionConfirmation.replace('{modelName}', `<strong>${modelName}</strong>`);
        addalfredMessage(confirmationText, 'assistant');
        updatealfredFooter(); // Mettre à jour le footer après la sélection
    }
    closealfredSelectModal();
}

function openFeedbackModal() {
    document.getElementById('feedbackOverlay').style.display = 'block';
    document.getElementById('feedbackModal').style.display = 'flex';
}

function closeFeedbackModal() {
    document.getElementById('feedbackOverlay').style.display = 'none';
    document.getElementById('feedbackModal').style.display = 'none';
}

async function submitFeedback() {
    const textarea = document.getElementById('feedbackText');
    const feedbackText = textarea.value.trim();
    if (!feedbackText) return;

    const submitBtn = document.querySelector('#feedbackModal .submit-btn');
    submitBtn.disabled = true;

    try {
        const response = await fetch('/api/feedback', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ feedbackText })
        });
        if (!response.ok) throw new Error('Réponse du serveur non valide.');
        
        addalfredMessage('✅ Merci pour votre feedback !', 'assistant');
        textarea.value = '';
        closeFeedbackModal();
    } catch (error) {
        alert('Erreur lors de l\'envoi du feedback : ' + error.message);
    } finally {
        submitBtn.disabled = false;
    }
}

function openAddRepertoireModal() {
    document.getElementById('addRepertoireOverlay').style.display = 'block';
    document.getElementById('addRepertoireModal').style.display = 'flex';
}

function closeAddRepertoireModal() {
    document.getElementById('addRepertoireOverlay').style.display = 'none';
    document.getElementById('addRepertoireModal').style.display = 'none';
}

async function submitRepertoireNumber() {
    const country = document.getElementById('Repertoire-country').value.trim();
    const city = document.getElementById('Repertoire-city').value.trim();
    const service = document.getElementById('Repertoire-service').value.trim();
    const number = document.getElementById('Repertoire-number').value.trim();

    if (!country || !city || !service || !number) {
        alert(alfred_TRANSLATIONS[alfredLanguage].addRepertoireModal.allFieldsRequired);
        return;
    }

    const submitBtn = document.getElementById('submit-Repertoire-btn');
    submitBtn.disabled = true;

    try {
        const response = await fetch('/api/repertoire', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ country, city, service, number })
        });
        const result = await response.json();
        if (!response.ok || result.error) throw new Error(result.message);

        alert(alfred_TRANSLATIONS[alfredLanguage].addRepertoireModal.addSuccess);
        // Vider les champs et fermer la modal
        document.getElementById('Repertoire-country').value = '';
        document.getElementById('Repertoire-city').value = '';
        document.getElementById('Repertoire-service').value = '';
        document.getElementById('Repertoire-number').value = '';
        closeAddRepertoireModal();
    } catch (error) {
        alert(alfred_TRANSLATIONS[alfredLanguage].addRepertoireModal.addError + ' ' + error.message);
    } finally {
        submitBtn.disabled = false;
    }
}

// Fonction utilitaire pour gérer l'affichage du footer du alfred
function updatealfredFooter() {
    const feedbackLink = document.getElementById('alfred-footer-feedback');
    const addNumberLink = document.getElementById('alfred-footer-add-number');
    
    if (window.selectedSheet === 'Repertoire') {
        feedbackLink.style.display = 'none';
        addNumberLink.style.display = 'block';
    } else {
        feedbackLink.style.display = 'block';
        addNumberLink.style.display = 'none';
    }
}

/**
 * Charge et affiche le tableau d'historique des documents mémorisés dans le manifeste MD5.
 */
async function loadDocumentHistory() {
    const container = document.getElementById('documents-list-container');
    if (!container) return;

    try {
        const res = await fetch('/api/documents');
        const data = await res.json();

        if (!data.success || !data.documents || data.documents.length === 0) {
            container.innerHTML = '<p style="color: var(--texte-secondaire); text-align: center; padding: 15px;">Aucun document présent dans l\'index pour le moment.</p>';
            return;
        }

        let html = `
        <div class="docs-table-wrapper">
            <table class="docs-table">
                <thead>
                    <tr>
                        <th>Fichier</th>
                        <th>Catégorie</th>
                        <th>Date d'indexation</th>
                        <th>Nœuds</th>
                    </tr>
                </thead>
                <tbody>`;

        data.documents.forEach(doc => {
            html += `<tr>
                <td>📄 <strong>${escapeHTML(doc.fileName)}</strong></td>
                <td><span class="badge-cat">${escapeHTML(doc.category)}</span></td>
                <td>${escapeHTML(doc.indexedAt)}</td>
                <td>${escapeHTML(String(doc.nodesAdded))}</td>
            </tr>`;
        });

        html += `</tbody></table></div>`;
        container.innerHTML = html;
    } catch (e) {
        console.error("Erreur chargement historique:", e);
        container.innerHTML = '<p style="color: #e74c3c; text-align: center;">Erreur lors du chargement de l\'historique.</p>';
    }
}

/**
 * Gère le téléversement et attend la fin de vectorisation avec disparition automatique.
 */
async function handleKnowledgeBaseUpload(e) {
    if (e && e.preventDefault) e.preventDefault();

    const categorySelect = document.getElementById('kb-category-select');
    const fileInput = document.getElementById('kb-file-upload');
    const uploadBtn = document.getElementById('kb-upload-btn');

    const statusBox = document.getElementById('kb-upload-status-box');
    const statusText = document.getElementById('kb-status-text');
    const statusSpinner = document.getElementById('kb-status-spinner');
    const progressBar = document.getElementById('kb-progress-bar');
    const statusFilename = document.getElementById('kb-status-filename');

    const file = fileInput && fileInput.files ? fileInput.files[0] : null;
    const category = categorySelect ? categorySelect.value : 'general';

    if (!file) {
        alert("Veuillez sélectionner un fichier avant de l'ajouter à l'index.");
        return;
    }

    const formData = new FormData();
    formData.append('category', category);
    formData.append('document', file);

    // ÉTAPE 1 : TÉLÉVERSEMENT EXPRÈS
    if (uploadBtn) uploadBtn.disabled = true;
    if (statusBox) statusBox.style.display = 'block';
    if (statusFilename) statusFilename.textContent = `Fichier : ${file.name}`;
    if (statusText) statusText.textContent = "📤 Téléversement du fichier en cours...";
    if (statusSpinner) statusSpinner.textContent = "📤";
    if (progressBar) {
        progressBar.className = "progress-bar-fill pulse";
        progressBar.style.width = "30%";
    }

    try {
        const response = await fetch('/api/upload-document', {
            method: 'POST',
            body: formData
        });

        const result = await response.json();

        if (!response.ok || !result.success) {
            throw new Error(result.message || "Erreur de téléversement.");
        }

        // ÉTAPE 2 : TRAITEMENT & VECTORISATION (Visuel)
        if (statusText) statusText.textContent = "🧠 Document en cours de traitement & vectorisation...";
        if (statusSpinner) statusSpinner.textContent = "⏳";
        if (progressBar) progressBar.style.width = "75%";

        // Sondeur d'arrière-plan (Vérification du manifeste toutes les 3s)
        const targetFileName = file.name;
        let isIndexed = false;
        let attempts = 0;
        const maxAttempts = 60; // Limite : 3 minutes max

        while (!isIndexed && attempts < maxAttempts) {
            await new Promise(r => setTimeout(r, 3000));
            attempts++;

            const docsRes = await fetch('/api/documents');
            const docsData = await docsRes.json();

            if (docsData.success && docsData.documents) {
                const found = docsData.documents.some(d => d.fileName === targetFileName);
                if (found) {
                    isIndexed = true;
                    await loadDocumentHistory(); // Mise à jour instantanée du tableau
                }
            }
        }

        if (isIndexed) {
            // ÉTAPE 3 : CONFIRMATION ET DISPARITION
            if (statusText) statusText.textContent = "✅ Traitement terminé ! Document mémorisé.";
            if (statusSpinner) statusSpinner.textContent = "🎉";
            if (progressBar) {
                progressBar.style.width = "100%";
                progressBar.className = "progress-bar-fill success";
            }

            if (fileInput) fileInput.value = '';

            // Masquer l'indicateur après 2,5 secondes
            setTimeout(() => {
                if (statusBox) statusBox.style.display = 'none';
            }, 2500);
        } else {
            throw new Error("Délai d'indexation dépassé. Le traitement continue sur le serveur.");
        }

    } catch (error) {
        if (statusText) statusText.textContent = `❌ Échec : ${error.message}`;
        if (statusSpinner) statusSpinner.textContent = "⚠️";
        if (progressBar) {
            progressBar.style.width = "100%";
            progressBar.className = "progress-bar-fill error";
        }
    } finally {
        if (uploadBtn) uploadBtn.disabled = false;
    }
}

/**
 * Ouvre la modale de profil en appliquant la classe d'affichage prioritaire.
 */
async function openProfileModal(e) {
    if (e && e.stopPropagation) e.stopPropagation();
    const appModal = document.getElementById("appSettingsModal");
    const appOverlay = document.getElementById("appSettingsOverlay");
    if (appModal) { appModal.style.display = "none"; appModal.classList.remove("open"); }
    if (appOverlay) { appOverlay.style.display = "none"; appOverlay.classList.remove("open"); }
    console.log("🔔 [Profil] Ouverture forcée au 1er plan...");

    // Fermer le menu du footer
    const popupMenu = document.getElementById('footer-popup-menu');
    if (popupMenu) popupMenu.classList.add('hidden');

    const emailToUse = currentUserEmail || 'invite@alfred.local';
    const emailInput = document.getElementById('profile-email');
    if (emailInput) emailInput.value = emailToUse;

    const overlay = document.getElementById('profileOverlay');
    const modal = document.getElementById('profileModal');

    if (overlay) {
     overlay.classList.add('active');
     overlay.style.display = 'flex';
     overlay.style.zIndex = '10040';
     overlay.style.backdropFilter = 'none';
 }
 if (modal) {
     modal.classList.add('active');
     modal.style.display = 'block';
     modal.style.zIndex = '10050';
 }

    if (!currentUserEmail) {
        const nameInput = document.getElementById('profile-name');
        const roleInput = document.getElementById('profile-role');
        if (nameInput) nameInput.value = 'Invité';
        if (roleInput) roleInput.value = 'Session Temporaire';
        return;
    }

    try {
        const res = await fetch(`/api/profile?email=${encodeURIComponent(currentUserEmail)}`);
        const data = await res.json();
        if (data.success && data.profile) {
            const nameInput = document.getElementById('profile-name');
            const roleInput = document.getElementById('profile-role');
            if (nameInput) nameInput.value = data.profile.displayName || '';
            if (roleInput) roleInput.value = data.profile.role || '';
        }
    } catch (err) {
        console.error("❌ [Profil] Erreur réseau :", err);
    }
}

/**
 * Ferme la modale de profil.
 */
function closeProfileModal(e) {
    if (e && e.preventDefault) e.preventDefault();
    if (e && e.stopPropagation) e.stopPropagation();
    const overlay = document.getElementById('profileOverlay');
    const modal = document.getElementById('profileModal');
    if (overlay) {
        overlay.classList.remove('active');
        overlay.style.display = 'none';
    }
    if (modal) {
        modal.classList.remove('active');
        modal.style.display = 'none';
    }
}

(function bindProfileCloseButtons() {
    if (window.__alfredProfileCloseBound) return;
    window.__alfredProfileCloseBound = true;
    document.addEventListener("click", (ev) => {
        const target = ev.target && ev.target.closest ? ev.target.closest("#profileModal .close-btn, #profileModal .cancel-btn, #profileOverlay") : null;
        if (!target) return;
        if (target.id === "profileOverlay" && ev.target !== target) return;
        closeProfileModal(ev);
    }, true);
})();

/**
 * Enregistre les informations du profil utilisateur en base.
 */
async function saveProfile() {
    const emailToUse = currentUserEmail || 'invite@alfred.local';
    const nameInput = document.getElementById('profile-name');
    const roleInput = document.getElementById('profile-role');

    const displayName = nameInput ? nameInput.value.trim() : '';
    const role = roleInput ? roleInput.value.trim() : '';
    const saveBtn = document.getElementById('save-profile-btn');

    if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.textContent = 'Enregistrement...';
    }

    try {
        const response = await fetch('/api/profile', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: emailToUse, displayName, role })
        });

        const result = await response.json();
        if (result.success) {
            alert('✅ Profil mis à jour avec succès !');
            closeProfileModal();
        } else {
            alert('❌ Erreur : ' + (result.message || 'Impossible de sauvegarder.'));
        }
    } catch (error) {
        alert('❌ Erreur de communication avec le serveur.');
    } finally {
        if (saveBtn) {
            saveBtn.disabled = false;
            saveBtn.textContent = 'Enregistrer';
        }
    }
}

/**
 * Ouvre la modale des paramètres de l'application et charge la configuration.
 */
async function openAppSettingsModal(e) {
    if (e && e.stopPropagation) e.stopPropagation();

    const popupMenu = document.getElementById('footer-popup-menu');
    if (popupMenu) popupMenu.classList.add('hidden');

    const overlay = document.getElementById('appSettingsOverlay');
    const modal = document.getElementById('appSettingsModal');

    if (overlay) overlay.classList.add('active');
    if (modal) modal.classList.add('active');

    // Charger la configuration actuelle
    try {
        const res = await fetch('/api/app-settings');
        const data = await res.json();
        if (data.success && data.settings) {
            if (data.settings.primaryColor) document.getElementById('setting-color-primary').value = data.settings.primaryColor;
            if (data.settings.accentColor) document.getElementById('setting-color-accent').value = data.settings.accentColor;
            if (data.settings.bgColor) document.getElementById('setting-color-bg').value = data.settings.bgColor;
        }
    } catch (err) {
        console.error("Erreur chargement paramètres :", err);
    }
}

/**
 * Ferme la modale des paramètres de l'application.
 */
function closeAppSettingsModal() {
    const overlay = document.getElementById('appSettingsOverlay');
    const modal = document.getElementById('appSettingsModal');
    if (overlay) overlay.classList.remove('active');
    if (modal) modal.classList.remove('active');
}

/**
 * Bascule entre les volets (Apparence / Liens).
 */
function switchSettingsTab(tabName) {
    document.querySelectorAll('.tab-btn').forEach(btn => btn.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach(content => content.classList.remove('active'));

    const activeContent = document.getElementById(`tab-${tabName}`);
    if (activeContent) activeContent.classList.add('active');

    const targetBtn = Array.from(document.querySelectorAll('.tab-btn')).find(b => b.getAttribute('onclick').includes(tabName));
    if (targetBtn) targetBtn.classList.add('active');
}

/**
 * Gère l'affichage dynamique du champ URL selon le type choisi.
 */
function toggleLinkUrlVisibility() {
    const typeSelect = document.getElementById('setting-link-type');
    const urlGroup = document.getElementById('setting-url-group');
    if (typeSelect && urlGroup) {
        urlGroup.style.display = typeSelect.value === 'title' ? 'none' : 'block';
    }
}

/**
 * Applique immédiatement le thème CSS choisi à l'application.
 */
function applyTheme(primary, accent, bg) {
    const root = document.documentElement;
    if (primary) root.style.setProperty('--bleu-principal', primary);
    if (accent) root.style.setProperty('--vert-accent', accent);
    if (bg) root.style.setProperty('--gris-fond-fonce', bg);
}

/**
 * Réinitialise le thème aux couleurs d'origine.
 */
function resetDefaultTheme() {
    document.getElementById('setting-color-primary').value = '#0F2F5B';
    document.getElementById('setting-color-accent').value = '#6ef936';
    document.getElementById('setting-color-bg').value = '#3a4a58';
    applyTheme('#0F2F5B', '#6ef936', '#3a4a58');
}

/**
 * Enregistre les préférences d'apparence sur le serveur.
 */
async function saveAppSettings() {
    const primaryColor = document.getElementById('setting-color-primary').value;
    const accentColor = document.getElementById('setting-color-accent').value;
    const bgColor = document.getElementById('setting-color-bg').value;

    applyTheme(primaryColor, accentColor, bgColor);

    try {
        const response = await fetch('/api/app-settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ settings: { primaryColor, accentColor, bgColor } })
        });
        const result = await response.json();
        if (result.success) {
            alert('✅ Paramètres sauvegardés avec succès !');
            closeAppSettingsModal();
        }
    } catch (e) {
        alert('❌ Erreur de sauvegarde des paramètres.');
    }
}

/**
 * Enregistre un nouveau lien dans les CSV de navigation.
 */
async function addNewNavigationLink() {
    const categoryFile = document.getElementById('setting-link-category').value;
    const type = document.getElementById('setting-link-type').value;
    const name = document.getElementById('setting-link-name').value.trim();
    const url = document.getElementById('setting-link-url').value.trim();

    if (!name || (type === 'link' && !url)) {
        alert("Veuillez remplir tous les champs obligatoires.");
        return;
    }

    try {
        const response = await fetch('/api/add-navigation-link', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ categoryFile, type, name, url })
        });
        const result = await response.json();
        if (result.success) {
            alert(result.message);
            document.getElementById('setting-link-name').value = '';
            document.getElementById('setting-link-url').value = '';
            refreshAllData(); // Rafraîchit les liens à chaud dans l'interface !
        } else {
            alert('❌ Erreur : ' + result.message);
        }
    } catch (e) {
        alert('❌ Erreur lors de l\'ajout du lien.');
    }
}

// Charger le thème personnalisé au démarrage
document.addEventListener('DOMContentLoaded', async () => {
    try {
        const res = await fetch('/api/app-settings');
        const data = await res.json();
        if (data.success && data.settings) {
            applyTheme(data.settings.primaryColor, data.settings.accentColor, data.settings.bgColor);
        }
    } catch (e) {
        // Conserver les variables par défaut si erreur
    }
});

window.showalfredTyping = typeof showalfredTyping === "function" ? showalfredTyping : null;
window.hidealfredTyping = typeof hidealfredTyping === "function" ? hidealfredTyping : null;


(function initUnifiedSettingsUi() {
  if (window.__alfredUnifiedSettingsBound) return;
  window.__alfredUnifiedSettingsBound = true;

  function switchTab(tabName) {
    document.querySelectorAll("#unified-settings-tabs .settings-tab-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-tab") === tabName);
    });
    document.querySelectorAll("#unified-settings-panels .unified-tab-panel").forEach((panel) => {
      panel.style.display = panel.getAttribute("data-panel") === tabName ? "" : "none";
    });
  }

  function openUnifiedModal() {
    const modal = document.getElementById("appSettingsModal");
    if (typeof openAppSettingsModal === "function") {
      try { openAppSettingsModal(); } catch (_) {}
    }
    if (modal) {
      modal.style.display = "block";
      modal.classList.add("open");
    }
    switchTab("account");
  }


  function applyAccountAccessMode(account) {
    const isLinked = Boolean(
      account &&
      (
        (account.aiServer && account.aiServer.enabled && account.aiServer.tunnelUrl) ||
        account.tunnelUrl
      )
    );
    const advancedTabs = ["app", "themes", "favorites", "prompts", "resources", "maintenance"];
    document.querySelectorAll("#unified-settings-tabs .settings-tab-btn").forEach((btn) => {
      const tab = btn.getAttribute("data-tab");
      if (advancedTabs.includes(tab)) {
        btn.style.display = isLinked ? "" : "none";
      }
    });
    document.body.classList.toggle("alfred-community-only", !isLinked);
    document.body.classList.toggle("alfred-personal-linked", isLinked);
  }


  
  
  async function generateMenuLinkToken() {
    const urlEl = document.getElementById("unified-link-url");
    const keyEl = document.getElementById("menu-link-key");
    const cmdEl = document.getElementById("menu-link-cmd");
    const stEl = document.getElementById("menu-quick-link-status");
    const rawUrl = urlEl ? urlEl.value.trim() : "";
    if (stEl) stEl.textContent = "Génération...";
    try {
      const res = await fetch("/api/me/link-token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          tunnelUrl: rawUrl || undefined,
          llmUrl: (document.getElementById("unified-link-llm-url")?.value || "").trim() || undefined,
          targetRole: document.getElementById("unified-link-target")?.value || "both",
          distro: document.getElementById("unified-link-distro")?.value || "debian",
          bgMode: document.getElementById("unified-link-bg-mode")?.value || "service"
        })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        if (keyEl) keyEl.value = data.token || "";
        if (cmdEl) cmdEl.value = data.claimCommand || "";
        if (urlEl && data.tunnelUrl) urlEl.value = data.tunnelUrl;
        if (stEl) stEl.textContent = "Clé générée (15 min). Collez la commande dans votre terminal.";
      } else {
        if (stEl) stEl.textContent = data.error || "Impossible de générer la clé.";
      }
    } catch (_) {
      if (stEl) stEl.textContent = "Erreur réseau";
    }
  }

  async function copyFieldValue(id, okMsg) {
    const el = document.getElementById(id);
    const stEl = document.getElementById("menu-quick-link-status");
    if (!el || !el.value) return;
    try { await navigator.clipboard.writeText(el.value); } catch (_) {}
    if (stEl) stEl.textContent = okMsg;
  }

  function bind() {
    const btn = document.getElementById("unified-settings-btn");
    if (btn) btn.addEventListener("click", openUnifiedModal);

    document.querySelectorAll("#unified-settings-tabs .settings-tab-btn").forEach((tBtn) => {
      tBtn.addEventListener("click", () => {
        const name = tBtn.getAttribute("data-tab");
        if (name) switchTab(name);
      });
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bind);
  } else {
    bind();
  }
})();


(function initResourceScheduleTab() {
  if (window.__alfredResScheduleBound) return;
  window.__alfredResScheduleBound = true;

  async function loadSchedule() {
    const statusEl = document.getElementById("res-save-status");
    try {
      const res = await fetch("/api/resources-schedule", { credentials: "same-origin" });
      if (!res.ok) return;
      const data = await res.json();
      if (!data || !data.success || !data.schedule) return;
      const s = data.schedule;
      const cEl = document.getElementById("res-max-concurrency");
      const iEl = document.getElementById("res-curiosity-sec");
      const stEl = document.getElementById("res-hours-start");
      const enEl = document.getElementById("res-hours-end");
      const pEl = document.getElementById("res-pause-outside");
      if (cEl) cEl.value = s.maxIdleConcurrency ?? 1;
      if (iEl) iEl.value = Math.round((s.curiosityIntervalMs ?? 45000) / 1000);
      if (stEl) stEl.value = s.activeHoursStart || "07:00";
      if (enEl) enEl.value = s.activeHoursEnd || "23:30";
      if (pEl) pEl.checked = Boolean(s.pauseOutsideSchedule);
    } catch (_) {
      if (statusEl) statusEl.textContent = "Lecture impossible";
    }
  }

  async function saveSchedule() {
    const statusEl = document.getElementById("res-save-status");
    const cEl = document.getElementById("res-max-concurrency");
    const iEl = document.getElementById("res-curiosity-sec");
    const stEl = document.getElementById("res-hours-start");
    const enEl = document.getElementById("res-hours-end");
    const pEl = document.getElementById("res-pause-outside");

    const payload = {
      maxIdleConcurrency: Number(cEl && cEl.value ? cEl.value : 1),
      curiosityIntervalMs: Number(iEl && iEl.value ? iEl.value : 45) * 1000,
      activeHoursStart: stEl && stEl.value ? stEl.value : "07:00",
      activeHoursEnd: enEl && enEl.value ? enEl.value : "23:30",
      pauseOutsideSchedule: Boolean(pEl && pEl.checked)
    };

    try {
      const res = await fetch("/api/resources-schedule", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (statusEl) {
        statusEl.textContent = data && data.success ? "Enregistré" : "Erreur";
      }
    } catch (_) {
      if (statusEl) statusEl.textContent = "Erreur réseau";
    }
  }

  function bind() {
    const saveBtn = document.getElementById("res-save-btn");
    if (saveBtn) saveBtn.addEventListener("click", saveSchedule);
    document.querySelectorAll('#unified-settings-tabs .settings-tab-btn[data-tab="resources"]').forEach((b) => {
      b.addEventListener("click", loadSchedule);
    });
    loadSchedule();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bind);
  } else {
    bind();
  }
})();


(function initSystemPromptTab() {
  if (window.__alfredSysPromptBound) return;
  window.__alfredSysPromptBound = true;

  function updateCount() {
    const ta = document.getElementById("sysprompt-textarea");
    const cnt = document.getElementById("sysprompt-count");
    if (ta && cnt) cnt.textContent = `${ta.value.length} car.`;
  }

  async function loadSystemPrompt() {
    const ta = document.getElementById("sysprompt-textarea");
    const statusEl = document.getElementById("sysprompt-status");
    try {
      const res = await fetch("/api/system-prompt", { credentials: "same-origin" });
      if (!res.ok) return;
      const data = await res.json();
      if (data && data.success && typeof data.content === "string" && ta) {
        ta.value = data.content;
        updateCount();
        if (statusEl) statusEl.textContent = "";
      }
    } catch (_) {
      if (statusEl) statusEl.textContent = "Lecture impossible";
    }
  }

  async function saveSystemPrompt() {
    const ta = document.getElementById("sysprompt-textarea");
    const statusEl = document.getElementById("sysprompt-status");
    if (!ta) return;
    try {
      const res = await fetch("/api/system-prompt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ content: ta.value })
      });
      const data = await res.json();
      if (statusEl) {
        statusEl.textContent = data && data.success ? "Enregistré (actif immédiatement)" : (data && data.error ? data.error : "Erreur");
      }
    } catch (_) {
      if (statusEl) statusEl.textContent = "Erreur réseau";
    }
  }

  function bind() {
    const ta = document.getElementById("sysprompt-textarea");
    const saveBtn = document.getElementById("sysprompt-save-btn");
    const reloadBtn = document.getElementById("sysprompt-reload-btn");
    if (ta) ta.addEventListener("input", updateCount);
    if (saveBtn) saveBtn.addEventListener("click", saveSystemPrompt);
    if (reloadBtn) reloadBtn.addEventListener("click", loadSystemPrompt);
    document.querySelectorAll("#unified-settings-tabs .settings-tab-btn").forEach((b) => {
      if (b.getAttribute("data-tab") === "prompts") {
        b.addEventListener("click", loadSystemPrompt);
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bind);
  } else {
    bind();
  }
})();


(function initMaintenanceTab() {
  if (window.__alfredMaintBound) return;
  window.__alfredMaintBound = true;

  async function loadMaintenanceStatus() {
    const pre = document.getElementById("maint-summary");
    const msg = document.getElementById("maint-status-msg");
    try {
      const res = await fetch("/api/maintenance/status", { credentials: "same-origin" });
      if (!res.ok) return;
      const data = await res.json();
      if (!data || !data.success) return;
      const fileLines = (data.files || []).map((f) =>
        `- ${f.name}: ${f.exists ? `${f.bytes} o` : "absent"}`
      );
      const summary = [
        `PID: ${data.pid} | Uptime: ${data.uptimeSec}s | Backups data: ${data.backupCount}`,
        ...fileLines,
        "--- Log récent ---",
        data.logTail || "(aucun log)"
      ].join("\n");
      if (pre) pre.textContent = summary;
      if (msg) msg.textContent = "À jour";
    } catch (_) {
      if (msg) msg.textContent = "Erreur lecture";
    }
  }

  async function pruneBackups() {
    const msg = document.getElementById("maint-status-msg");
    try {
      const res = await fetch("/api/maintenance/prune-backups", {
        method: "POST",
        credentials: "same-origin"
      });
      const data = await res.json();
      if (msg) {
        msg.textContent = data && data.success ? `${data.removed} sauvegarde(s) supprimée(s)` : "Erreur purge";
      }
      await loadMaintenanceStatus();
    } catch (_) {
      if (msg) msg.textContent = "Erreur réseau";
    }
  }

  function bind() {
    const refreshBtn = document.getElementById("maint-refresh-btn");
    const pruneBtn = document.getElementById("maint-prune-btn");
    if (refreshBtn) refreshBtn.addEventListener("click", loadMaintenanceStatus);
    if (pruneBtn) pruneBtn.addEventListener("click", pruneBackups);
    document.querySelectorAll("#unified-settings-tabs .settings-tab-btn").forEach((b) => {
      if (b.getAttribute("data-tab") === "maintenance") {
        b.addEventListener("click", loadMaintenanceStatus);
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bind);
  } else {
    bind();
  }
})();


(function syncTopSettingsTabs() {
  if (window.__alfredTopTabsSynced) return;
  window.__alfredTopTabsSynced = true;

  function activateTopTab(tabName) {
    document.querySelectorAll("#unified-settings-tabs .settings-tab-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-tab") === tabName);
    });

    const themeTab = document.getElementById("tab-theme");
    const linksTab = document.getElementById("tab-links");
    if (themeTab) themeTab.classList.toggle("active", tabName === "themes");
    if (linksTab) linksTab.classList.toggle("active", tabName === "favorites");

    document.querySelectorAll("#unified-settings-panels .unified-tab-panel").forEach((panel) => {
      const pName = panel.getAttribute("data-panel");
      panel.style.display = pName === tabName ? "" : "none";
    });
  }

  function bindTopTabs() {
    document.querySelectorAll("#unified-settings-tabs .settings-tab-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        const name = btn.getAttribute("data-tab");
        if (name) activateTopTab(name);
      });
    });

    const unifiedBtn = document.getElementById("unified-settings-btn");
    if (unifiedBtn) {
      unifiedBtn.addEventListener("click", () => {
        setTimeout(() => activateTopTab("account"), 0);
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bindTopTabs);
  } else {
    bindTopTabs();
  }
})();


(function initUnifiedAccountAndLink() {
  if (window.__alfredUnifiedAccountLinkBound) return;
  window.__alfredUnifiedAccountLinkBound = true;

  async function loadUnifiedAccount() {
    const emailEl = document.getElementById("unified-profile-email");
    const nameEl = document.getElementById("unified-profile-name");
    const roleEl = document.getElementById("unified-profile-role");
    const email = (typeof currentUserEmail !== "undefined" && currentUserEmail) ? currentUserEmail : "invite@alfred.local";
    if (emailEl) emailEl.value = email;
    if (!email || email === "invite@alfred.local") return;
    try {
      const res = await fetch("/api/profile?email=" + encodeURIComponent(email), { credentials: "same-origin" });
      if (!res.ok) return;
      const data = await res.json();
      if (data && data.success && data.profile) {
        if (nameEl) nameEl.value = data.profile.displayName || "";
        if (roleEl) roleEl.value = data.profile.role || "";
      }
    } catch (_) {}
  }

  async function saveUnifiedAccount() {
    const emailEl = document.getElementById("unified-profile-email");
    const nameEl = document.getElementById("unified-profile-name");
    const roleEl = document.getElementById("unified-profile-role");
    const statusEl = document.getElementById("unified-profile-status");
    try {
      const res = await fetch("/api/profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          email: emailEl ? emailEl.value : "",
          displayName: nameEl ? nameEl.value : "",
          role: roleEl ? roleEl.value : ""
        })
      });
      const data = await res.json();
      if (statusEl) statusEl.textContent = (data && data.success) ? "Profil enregistré" : (data && data.error ? data.error : "Erreur");
    } catch (_) {
      if (statusEl) statusEl.textContent = "Erreur réseau";
    }
  }

  async function loadUnifiedLink() {
    const urlEl = document.getElementById("unified-link-url");
    const tokenEl = document.getElementById("unified-link-token");
    try {
      const saved = JSON.parse(localStorage.getItem("alfred_ai_link") || "{}");
      if (urlEl && saved.url) urlEl.value = saved.url;
      if (tokenEl && saved.token) tokenEl.value = saved.token;
    } catch (_) {}
    try {
      const res = await fetch("/api/me", { credentials: "same-origin" });
      if (res.ok) {
        const data = await res.json();
        const ai = data && data.account && data.account.aiServer ? data.account.aiServer : {};
        const srvUrl = ai.tunnelUrl || (data && data.account && data.account.tunnelUrl) || "";
        if (urlEl && srvUrl) urlEl.value = srvUrl;
        if (data && data.account) applyAccountAccessMode(data.account);
      }
    } catch (_) {}
  }

  async function saveUnifiedLink() {
    const urlEl = document.getElementById("unified-link-url");
    const tokenEl = document.getElementById("unified-link-token");
    const statusEl = document.getElementById("unified-link-status");
    const cleanUrl = urlEl ? urlEl.value.trim() : "";
    const tokenVal = tokenEl ? tokenEl.value : "";
    localStorage.setItem("alfred_ai_link", JSON.stringify({
      url: cleanUrl,
      token: tokenVal
    }));
    if (statusEl) statusEl.textContent = "Enregistrement...";
    try {
      const payload = cleanUrl
        ? { enabled: true, tunnelUrl: cleanUrl, ...(tokenVal.trim() ? { apiKey: tokenVal.trim() } : {}) }
        : { enabled: false, clear: true };
      const res = await fetch("/api/me/ai-server", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        if (tokenEl) tokenEl.value = "";
        if (statusEl) statusEl.textContent = "Liaison enregistrée sur le compte";
        if (data.account) applyAccountAccessMode(data.account);
      } else {
        if (statusEl) statusEl.textContent = data.error || "Enregistré localement (session requise pour le compte)";
      }
    } catch (_) {
      if (statusEl) statusEl.textContent = "Liaison enregistrée localement";
    }
  }

  async function testUnifiedLink() {
    const urlEl = document.getElementById("unified-link-url");
    const statusEl = document.getElementById("unified-link-status");
    const target = (urlEl && urlEl.value.trim()) ? urlEl.value.trim() : "/api/resources-schedule";
    if (statusEl) statusEl.textContent = "Test en cours...";
    try {
      const res = await fetch(target, { credentials: "same-origin" });
      if (statusEl) statusEl.textContent = res.ok ? "Connexion active (" + res.status + ")" : "Réponse " + res.status;
    } catch (_) {
      if (statusEl) statusEl.textContent = "Joignable / CORS ou hors ligne";
    }
  }

  function bind() {
    async function generateMenuLinkToken() {
      const urlEl = document.getElementById("unified-link-url");
      const keyEl = document.getElementById("menu-link-key");
      const cmdEl = document.getElementById("menu-link-cmd");
      const stEl = document.getElementById("menu-quick-link-status");
      const rawUrl = urlEl ? urlEl.value.trim() : "";
      if (stEl) stEl.textContent = "Génération...";
      try {
        const res = await fetch("/api/me/link-token", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ tunnelUrl: rawUrl || undefined })
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.success) {
          if (keyEl) keyEl.value = data.token || "";
          if (cmdEl) cmdEl.value = data.claimCommand || "";
          if (urlEl && data.tunnelUrl) urlEl.value = data.tunnelUrl;
          if (stEl) stEl.textContent = "Clé générée (15 min). Collez la commande dans votre terminal.";
        } else {
          if (stEl) stEl.textContent = data.error || "Impossible de générer la clé.";
        }
      } catch (_) {
        if (stEl) stEl.textContent = "Erreur réseau";
      }
    }

    async function copyFieldValue(id, okMsg) {
      const el = document.getElementById(id);
      const stEl = document.getElementById("menu-quick-link-status");
      if (!el || !el.value) return;
      try { await navigator.clipboard.writeText(el.value); } catch (_) {}
      if (stEl) stEl.textContent = okMsg;
    }

    const pSave = document.getElementById("unified-profile-save-btn");
    const lSave = document.getElementById("unified-link-save-btn");
    const lTest = document.getElementById("unified-link-test-btn");
    if (pSave) pSave.addEventListener("click", saveUnifiedAccount);
    if (lSave) lSave.addEventListener("click", saveUnifiedLink);
    if (lTest) lTest.addEventListener("click", testUnifiedLink);
    const genBtn = document.getElementById("menu-gen-link-btn");
    const copyCmdBtn = document.getElementById("menu-copy-link-cmd-btn");
    const copyKeyBtn = document.getElementById("menu-copy-link-key-btn");
    if (genBtn) genBtn.addEventListener("click", generateMenuLinkToken);
    if (copyCmdBtn) copyCmdBtn.addEventListener("click", () => copyFieldValue("menu-link-cmd", "Commande copiée."));
    if (copyKeyBtn) copyKeyBtn.addEventListener("click", () => copyFieldValue("menu-link-key", "Clé copiée."));

    document.querySelectorAll("#unified-settings-tabs .settings-tab-btn").forEach((b) => {
      const tab = b.getAttribute("data-tab");
      if (tab === "account") b.addEventListener("click", loadUnifiedAccount);
      if (tab === "link") b.addEventListener("click", loadUnifiedLink);
    });
    loadUnifiedAccount();
    loadUnifiedLink();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bind);
  } else {
    bind();
  }
})();


(function redirectProfileModalToUnified() {
  if (window.__alfredProfileRedirected) return;
  window.__alfredProfileRedirected = true;
  const origOpen = window.openProfileModal;
  window.openProfileModal = function(e) {
    if (e && e.preventDefault) e.preventDefault();
    if (e && e.stopPropagation) e.stopPropagation();
    const popupMenu = document.getElementById("footer-popup-menu");
    if (popupMenu) popupMenu.classList.add("hidden");
    const appModal = document.getElementById("appSettingsModal");
    if (appModal) { appModal.style.display = "block"; appModal.classList.add("open"); }
    const tabBtn = document.querySelector("#unified-settings-tabs .settings-tab-btn[data-tab='account']");
    if (tabBtn) tabBtn.click();
    return false;
  };
  if (typeof origOpen === "function") window.__origOpenProfileModal = origOpen;
})();


(function initCustomPromptsAndAssistants() {
  if (window.__alfredCustomPromptsAssistantsBound) return;
  window.__alfredCustomPromptsAssistantsBound = true;

  let customPrompts = [];
  let customAssistants = [];

  function setToggleState(expanded) {
    const body = document.getElementById("sysprompt-collapse-body");
    const btn = document.getElementById("sysprompt-toggle-btn");
    if (body) body.style.display = expanded ? "flex" : "none";
    if (btn) btn.textContent = expanded ? "Replier" : "Déplier";
  }

  function renderPromptSelect() {
    const sel = document.getElementById("custom-assistant-prompt-select");
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = "<option value=\"\">-- Prompt principal par défaut --</option>";
    customPrompts.forEach((p) => {
      const opt = document.createElement("option");
      opt.value = p.id;
      opt.textContent = p.name;
      sel.appendChild(opt);
    });
    if (prev) sel.value = prev;
  }

  function renderCustomPrompts() {
    const listEl = document.getElementById("custom-prompts-list");
    renderPromptSelect();
    if (!listEl) return;
    listEl.innerHTML = "";
    customPrompts.forEach((p) => {
      const row = document.createElement("div");
      row.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 8px;border:1px solid rgba(128,128,128,0.2);border-radius:4px;font-size:12px;";
      const title = document.createElement("span");
      title.textContent = p.name;
      const actions = document.createElement("div");
      actions.style.cssText = "display:flex;gap:6px;";
      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.textContent = "Éditer";
      editBtn.addEventListener("click", () => {
        document.getElementById("custom-prompt-id").value = p.id;
        document.getElementById("custom-prompt-name").value = p.name;
        document.getElementById("custom-prompt-content").value = p.content;
      });
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.textContent = "Supprimer";
      delBtn.addEventListener("click", async () => {
        await fetch("/api/custom-prompts/" + encodeURIComponent(p.id), { method: "DELETE", credentials: "same-origin" });
        await refreshAll();
      });
      actions.appendChild(editBtn);
      actions.appendChild(delBtn);
      row.appendChild(title);
      row.appendChild(actions);
      listEl.appendChild(row);
    });
  }

  function injectAssistantsIntoUi() {
    window.__alfredCustomAssistants = customAssistants;
    window.__alfredCustomPrompts = customPrompts;

    document.querySelectorAll("[data-custom-assistant=\"1\"]").forEach((el) => el.remove());

    const modelsList = document.querySelector(".alfred-models-list");
    const defaultSel = document.getElementById("setting-default-agent");
    const savedDefault = localStorage.getItem("alfred_default_agent") || "alfred - MajorDOM";

    if (defaultSel) {
      const baseValues = ["alfred - MajorDOM", "Agenda", "Répertoire", "Assistant Intelligent", "Analyse de Code"];
      Array.from(defaultSel.options).forEach((opt) => {
        if (!baseValues.includes(opt.value)) opt.remove();
      });
      customAssistants.forEach((asst) => {
        const sheetVal = "custom:" + asst.id;
        const opt = document.createElement("option");
        opt.value = sheetVal;
        opt.textContent = asst.name + " (Agent lié)";
        defaultSel.appendChild(opt);
      });
      defaultSel.value = savedDefault;
    }

    if (!modelsList) return;
    customAssistants.forEach((asst) => {
      const sheetVal = "custom:" + asst.id;
      const item = document.createElement("div");
      item.className = "alfred-model-item";
      item.setAttribute("data-custom-assistant", "1");
      item.setAttribute("data-model", asst.name);
      item.setAttribute("data-sheet", sheetVal);

      const promptObj = customPrompts.find((p) => p.id === asst.promptId);
      const activePromptText = (promptObj && promptObj.content) || asst.systemPrompt || "";

      item.innerHTML =
        "<div class=\"model-icon\">🤖</div>" +
        "<div class=\"model-info\">" +
          "<h4>" + escapeHtmlSimple(asst.name) + "</h4>" +
          "<p>" + escapeHtmlSimple(asst.description || "Agent dédié lié via Liaison IA") + "</p>" +
        "</div>" +
        "<div class=\"model-status\">🟢 Lié</div>";

      item.addEventListener("click", () => {
        document.querySelectorAll(".alfred-model-item").forEach((el) => el.classList.remove("active"));
        item.classList.add("active");
        window.__alfredSelectedCustomAssistant = {
          id: asst.id,
          name: asst.name,
          promptId: asst.promptId || "",
          systemPrompt: activePromptText
        };
        if (typeof updateAllModelStatuses === "function") updateAllModelStatuses();
      });

      modelsList.appendChild(item);
    });
  }

  (function initDefaultAgentSetting() {
    if (window.__alfredDefaultAgentBound) return;
    window.__alfredDefaultAgentBound = true;
    const saved = localStorage.getItem("alfred_default_agent");
    if (saved) {
      window.selectedSheet = saved;
      const titleEl = document.getElementById("alfredModelTitle");
      if (titleEl && !titleEl.textContent.trim()) {
        titleEl.textContent = saved;
      }
    }
    document.addEventListener("change", (ev) => {
      if (ev.target && ev.target.id === "setting-default-agent") {
        const val = ev.target.value || "alfred - MajorDOM";
        localStorage.setItem("alfred_default_agent", val);
        window.selectedSheet = val;
        const optText = ev.target.selectedOptions && ev.target.selectedOptions[0]
          ? ev.target.selectedOptions[0].textContent.replace(" (Agent lié)", "")
          : val;
        const titleEl = document.getElementById("alfredModelTitle");
        if (titleEl) titleEl.textContent = optText;
      }
    });
  })();

  function escapeHtmlSimple(s) {
    return String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]));
  }

  function renderCustomAssistants() {
    const listEl = document.getElementById("custom-assistants-list");
    injectAssistantsIntoUi();
    if (!listEl) return;
    listEl.innerHTML = "";
    customAssistants.forEach((a) => {
      const row = document.createElement("div");
      row.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 8px;border:1px solid rgba(128,128,128,0.2);border-radius:4px;font-size:12px;";
      const pObj = customPrompts.find((p) => p.id === a.promptId);
      const label = document.createElement("span");
      label.textContent = a.name + (pObj ? " [" + pObj.name + "]" : "");
      const actions = document.createElement("div");
      actions.style.cssText = "display:flex;gap:6px;";
      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.textContent = "Éditer";
      editBtn.addEventListener("click", () => {
        document.getElementById("custom-assistant-id").value = a.id;
        document.getElementById("custom-assistant-name").value = a.name;
        document.getElementById("custom-assistant-desc").value = a.description || "";
        const sel = document.getElementById("custom-assistant-prompt-select");
        if (sel) sel.value = a.promptId || "";
      });
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.textContent = "Supprimer";
      delBtn.addEventListener("click", async () => {
        await fetch("/api/custom-assistants/" + encodeURIComponent(a.id), { method: "DELETE", credentials: "same-origin" });
        await refreshAll();
      });
      actions.appendChild(editBtn);
      actions.appendChild(delBtn);
      row.appendChild(label);
      row.appendChild(actions);
      listEl.appendChild(row);
    });
  }

  async function refreshAll() {
    try {
      const [r1, r2] = await Promise.all([
        fetch("/api/custom-prompts", { credentials: "same-origin" }),
        fetch("/api/custom-assistants", { credentials: "same-origin" })
      ]);
      if (r1.ok) {
        const d1 = await r1.json();
        if (d1 && Array.isArray(d1.prompts)) customPrompts = d1.prompts;
      }
      if (r2.ok) {
        const d2 = await r2.json();
        if (d2 && Array.isArray(d2.assistants)) customAssistants = d2.assistants;
      }
      renderCustomPrompts();
      renderCustomAssistants();
    } catch (_) {}
  }

  function patchFetchForAssistantPrompt() {
    if (window.__alfredFetchPromptPatched || typeof window.fetch !== "function") return;
    window.__alfredFetchPromptPatched = true;
    const origFetch = window.fetch.bind(window);
    window.fetch = function(input, init) {
      try {
        const url = typeof input === "string" ? input : (input && input.url) || "";
        const active = window.__alfredActiveAssistant;
        if (active && active.systemPrompt && init && typeof init.body === "string" && url.includes("/api/")) {
          const parsed = JSON.parse(init.body);
          if (parsed && typeof parsed === "object" && !parsed.systemPrompt) {
            parsed.systemPrompt = active.systemPrompt;
            parsed.assistantId = active.id;
            init = { ...init, body: JSON.stringify(parsed) };
          }
        }
      } catch (_) {}
      return origFetch(input, init);
    };
  }

  function bind() {
    setToggleState(false);
    patchFetchForAssistantPrompt();

    const toggleBtn = document.getElementById("sysprompt-toggle-btn");
    if (toggleBtn) {
      toggleBtn.addEventListener("click", () => {
        const body = document.getElementById("sysprompt-collapse-body");
        const isOpen = body && body.style.display !== "none";
        setToggleState(!isOpen);
      });
    }

    const pSave = document.getElementById("custom-prompt-save-btn");
    const pClear = document.getElementById("custom-prompt-clear-btn");
    if (pSave) {
      pSave.addEventListener("click", async () => {
        const id = document.getElementById("custom-prompt-id").value;
        const name = document.getElementById("custom-prompt-name").value;
        const content = document.getElementById("custom-prompt-content").value;
        const status = document.getElementById("custom-prompt-status");
        const res = await fetch("/api/custom-prompts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ id: id || undefined, name, content })
        });
        const data = await res.json();
        if (status) status.textContent = (data && data.success) ? "Enregistré" : (data && data.error ? data.error : "Erreur");
        if (data && data.success) {
          document.getElementById("custom-prompt-id").value = "";
          await refreshAll();
        }
      });
    }
    if (pClear) {
      pClear.addEventListener("click", () => {
        document.getElementById("custom-prompt-id").value = "";
        document.getElementById("custom-prompt-name").value = "";
        document.getElementById("custom-prompt-content").value = "";
        const status = document.getElementById("custom-prompt-status");
        if (status) status.textContent = "";
      });
    }

    const aSave = document.getElementById("custom-assistant-save-btn");
    const aClear = document.getElementById("custom-assistant-clear-btn");
    if (aSave) {
      aSave.addEventListener("click", async () => {
        const id = document.getElementById("custom-assistant-id").value;
        const name = document.getElementById("custom-assistant-name").value;
        const description = document.getElementById("custom-assistant-desc").value;
        const promptId = document.getElementById("custom-assistant-prompt-select").value;
        const status = document.getElementById("custom-assistant-status");
        const res = await fetch("/api/custom-assistants", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ id: id || undefined, name, description, promptId })
        });
        const data = await res.json();
        if (status) status.textContent = (data && data.success) ? "Assistant enregistré" : (data && data.error ? data.error : "Erreur");
        if (data && data.success) {
          document.getElementById("custom-assistant-id").value = "";
          await refreshAll();
        }
      });
    }
    if (aClear) {
      aClear.addEventListener("click", () => {
        document.getElementById("custom-assistant-id").value = "";
        document.getElementById("custom-assistant-name").value = "";
        document.getElementById("custom-assistant-desc").value = "";
        const sel = document.getElementById("custom-assistant-prompt-select");
        if (sel) sel.value = "";
        const status = document.getElementById("custom-assistant-status");
        if (status) status.textContent = "";
      });
    }

    document.querySelectorAll("#unified-settings-tabs .settings-tab-btn").forEach((b) => {
      if (b.getAttribute("data-tab") === "prompts") b.addEventListener("click", refreshAll);
    });
    refreshAll();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bind);
  } else {
    bind();
  }
})();


(function enforceFullAppSettingsClose() {
  if (window.__alfredFullAppSettingsCloseBound) return;
  window.__alfredFullAppSettingsCloseBound = true;

  function hideAppSettingsCompletely(e) {
    if (e && e.preventDefault) e.preventDefault();
    if (e && e.stopPropagation) e.stopPropagation();
    const modal = document.getElementById("appSettingsModal");
    const overlay = document.getElementById("appSettingsOverlay");
    if (modal) {
      modal.classList.remove("active", "open", "show");
      modal.style.display = "none";
      modal.style.backdropFilter = "none";
    }
    if (overlay) {
      overlay.classList.remove("active", "open", "show");
      overlay.style.display = "none";
      overlay.style.backdropFilter = "none";
    }
  }

  const origClose = window.closeAppSettingsModal;
  window.closeAppSettingsModal = function(e) {
    if (typeof origClose === "function") {
      try { origClose.call(this, e); } catch (_) {}
    }
    hideAppSettingsCompletely(e);
  };

  document.addEventListener("click", (ev) => {
    const btn = ev.target && ev.target.closest ? ev.target.closest("#appSettingsModal .close-btn") : null;
    if (btn) hideAppSettingsCompletely(ev);
  }, true);
})();


(function initTypewriterSettingAndInstantRender() {
  if (window.__alfredTypewriterFixBound) return;
  window.__alfredTypewriterFixBound = true;

  const STORAGE_KEY = "alfred_typewriter_enabled";
  if (typeof window.__alfredTypewriterEnabled !== "boolean") {
    const saved = localStorage.getItem(STORAGE_KEY);
    window.__alfredTypewriterEnabled = saved === null ? false : saved === "true";
  }
  window.__alfredIsInitialPageLoad = true;

  function formatFullMessageText(rawText) {
    let s = String(rawText || "");
    s = s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    s = s.replace(/^####\s+(.*)$/gm, "<h4>$1</h4>");
    s = s.replace(/^###\s+(.*)$/gm, "<h3>$1</h3>");
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.split("\n").join("<br>");
    return s;
  }

  function renderAllCachedMessagesInstantly() {
    if (!window.__alfredTypewriterEnabled || !window.__alfredIsInitialPageLoad) {
      const candidates = document.querySelectorAll(
        ".message.assistant .message-content, .chat-message.assistant .text, .bot-message .message-text, [data-message-role=\"assistant\"] .content"
      );
      candidates.forEach((el) => {
        const raw = el.getAttribute("data-raw-text") || el.textContent || "";
        if (!raw.trim()) return;
        if (!el.getAttribute("data-raw-text")) el.setAttribute("data-raw-text", raw);
        if (raw.includes("**") || raw.includes("###") || raw.includes("\n")) {
          el.innerHTML = formatFullMessageText(raw);
        }
        el.dataset.renderedInstant = "1";
      });
    }
  }

  const origSetTimeout = window.setTimeout.bind(window);
  window.setTimeout = function(fn, delay, ...args) {
    if (!window.__alfredTypewriterEnabled && typeof fn === "function") {
      const src = fn.toString();
      if (src.includes("typewriter") || src.includes("charIndex") || src.includes("textContent") || src.includes("innerHTML")) {
        renderAllCachedMessagesInstantly();
        return 0;
      }
    }
    return origSetTimeout(fn, delay, ...args);
  };

  function bindCheckbox() {
    const cb = document.getElementById("setting-typewriter-enabled");
    if (!cb) return;
    cb.checked = Boolean(window.__alfredTypewriterEnabled);
    cb.addEventListener("change", () => {
      window.__alfredTypewriterEnabled = Boolean(cb.checked);
      localStorage.setItem(STORAGE_KEY, String(window.__alfredTypewriterEnabled));
      if (!window.__alfredTypewriterEnabled) {
        renderAllCachedMessagesInstantly();
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      bindCheckbox();
      renderAllCachedMessagesInstantly();
    });
  } else {
    bindCheckbox();
    renderAllCachedMessagesInstantly();
  }

  window.addEventListener("load", () => {
    renderAllCachedMessagesInstantly();
    origSetTimeout(() => {
      window.__alfredIsInitialPageLoad = false;
    }, 800);
  });
})();


(function initResourcesSchedulePanel() {
  if (window.__alfredResourcesPanelBound) return;
  window.__alfredResourcesPanelBound = true;

  function updateRamPercents() {
    const total = Math.max(1, Number(document.getElementById("res-total-ram-gb")?.value) || 16);
    const userGb = Number(document.getElementById("res-user-ram-gb")?.value) || 0;
    const globalGb = Number(document.getElementById("res-global-ram-gb")?.value) || 0;
    const uPct = document.getElementById("res-user-ram-pct");
    const gPct = document.getElementById("res-global-ram-pct");
    if (uPct) uPct.textContent = "(" + Math.round((userGb / total) * 100) + "%)";
    if (gPct) gPct.textContent = "(" + Math.round((globalGb / total) * 100) + "%)";
  }

  function applyScheduleToForm(sched) {
    if (!sched) return;
    const setVal = (id, v) => { const el = document.getElementById(id); if (el && v !== undefined) el.value = v; };
    const setChk = (id, v) => { const el = document.getElementById(id); if (el && typeof v === "boolean") el.checked = v; };
    setVal("res-total-ram-gb", sched.totalMemoryGb ?? 16);
    setVal("res-user-ram-gb", sched.userSystemMemoryGb ?? 6);
    setVal("res-global-ram-gb", sched.globalSystemMemoryGb ?? 6);
    setVal("res-cpu-pct", sched.cpuLimitPercent ?? 70);
    setVal("res-concurrency", sched.maxIdleConcurrency ?? 1);
    setChk("res-curiosity-enabled", sched.curiositySchedule?.enabled ?? true);
    setVal("res-curiosity-start", sched.curiositySchedule?.start || "08:00");
    setVal("res-curiosity-end", sched.curiositySchedule?.end || "22:00");
    setChk("res-maintenance-enabled", sched.maintenanceSchedule?.enabled ?? true);
    setVal("res-maintenance-start", sched.maintenanceSchedule?.start || "02:00");
    setVal("res-maintenance-end", sched.maintenanceSchedule?.end || "04:00");
    updateRamPercents();
  }

  async function loadSchedule() {
    try {
      const res = await fetch("/api/resource-schedule", { credentials: "same-origin" });
      if (!res.ok) return;
      const data = await res.json();
      if (data && data.success && data.schedule) applyScheduleToForm(data.schedule);
    } catch (_) {}
  }

  async function saveSchedule() {
    const statusEl = document.getElementById("res-status-msg");
    const payload = {
      totalMemoryGb: Number(document.getElementById("res-total-ram-gb")?.value) || 16,
      userSystemMemoryGb: Number(document.getElementById("res-user-ram-gb")?.value) || 0,
      globalSystemMemoryGb: Number(document.getElementById("res-global-ram-gb")?.value) || 0,
      cpuLimitPercent: Number(document.getElementById("res-cpu-pct")?.value) || 70,
      maxIdleConcurrency: Number(document.getElementById("res-concurrency")?.value) || 1,
      curiositySchedule: {
        enabled: Boolean(document.getElementById("res-curiosity-enabled")?.checked),
        start: document.getElementById("res-curiosity-start")?.value || "08:00",
        end: document.getElementById("res-curiosity-end")?.value || "22:00"
      },
      maintenanceSchedule: {
        enabled: Boolean(document.getElementById("res-maintenance-enabled")?.checked),
        start: document.getElementById("res-maintenance-start")?.value || "02:00",
        end: document.getElementById("res-maintenance-end")?.value || "04:00"
      }
    };
    try {
      const res = await fetch("/api/resource-schedule", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (statusEl) {
        statusEl.textContent = data && data.success ? "Enregistré dans data/resource_schedule.json" : (data.error || "Erreur d'enregistrement");
      }
    } catch (err) {
      if (statusEl) statusEl.textContent = "Erreur réseau : " + err.message;
    }
  }

  document.addEventListener("input", (ev) => {
    if (["res-total-ram-gb", "res-user-ram-gb", "res-global-ram-gb"].includes(ev.target?.id)) {
      updateRamPercents();
    }
  });
  document.addEventListener("click", (ev) => {
    if (ev.target && ev.target.id === "res-save-btn") saveSchedule();
    if (ev.target && ev.target.closest && ev.target.closest("[data-tab='resources']")) loadSchedule();
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => { updateRamPercents(); loadSchedule(); });
  } else {
    updateRamPercents();
    loadSchedule();
  }
})();
