        const module = { exports: {} };
        const exports = module.exports;
        const react = require("react");
        let reactDom;
        try {
            reactDom = require("react-dom");
        } catch {
            reactDom = undefined;
        }
        const name = "dsh-subscription-management";
        const inject = ["slots"];
