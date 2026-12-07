const { backgroundQaEnabled } = require("./src/features/driver-v2/gps/background-mode");
if (backgroundQaEnabled()) require("./src/features/driver-v2/gps/native-background");
require("expo-router/entry");
