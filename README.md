# Silkloop pour ordinateur

Application de bureau de **Silkloop**, le logiciel de gestion d'entreprise tout-en-un : https://silkloop.vercel.app

## Télécharger
- **Windows** : [Silkloop-Setup.exe](https://github.com/GalaxiaC2S4/silkloop-app/releases/latest/download/Silkloop-Setup.exe)
- **Mac** (Intel et Apple Silicon) : [Silkloop.dmg](https://github.com/GalaxiaC2S4/silkloop-app/releases/latest/download/Silkloop.dmg)
- **iPhone, iPad, Android** : ouvrez https://silkloop.vercel.app/installer et ajoutez Silkloop à l'écran d'accueil.

Les installateurs ne sont pas encore signés : Windows peut afficher « Windows a protégé votre ordinateur » (cliquez sur « Informations complémentaires » › « Exécuter quand même ») et macOS demande, au premier lancement, un clic droit › Ouvrir.

## Fonctionnement
L'application ouvre Silkloop dans sa propre fenêtre (Electron). Vos données restent sur votre espace Silkloop sécurisé ; l'application ne garde que votre session de connexion et la taille de la fenêtre. Fermer la fenêtre la laisse dans la zone de notification ; « Quitter Silkloop » la ferme vraiment.

## Publier une nouvelle version
Modifier `version` dans `package.json`, puis pousser une étiquette `vX.Y.Z` : GitHub Actions fabrique les installateurs Windows et Mac et les publie dans « Releases ».
