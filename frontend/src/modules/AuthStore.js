export default {
	hasActiveToken() {
		return Date.parse(localStorage.getItem("auth")) - 60000 > Date.now();
	},

	set({ expires }) {
		localStorage.setItem("auth", expires);
	},

	clear() {
		localStorage.removeItem("auth");
	},
};
