import { setTimeout as sleep } from "node:timers/promises";

// pushes 100 varied forms through the pipeline, 2s apart

const firsts = ["Amara", "Tunde", "Grace", "Liam", "Priya", "Sofia", "Kwame", "Ella", "Noah", "Zainab"];
const lasts = ["Okafor", "Smith", "Patel", "Nwosu", "Brown", "Garcia", "Chen", "Ade Williams", "Taylor", "Hassan"];
const streets = ["12 Mare Street", "4 Church Lane", "88 High Road", "23 Abbey Walk", "7 Ridley Avenue"];
const towns = ["London", "Bristol", "Leeds", "Manchester", "Sheffield"];
const postcodes = ["E15 4BZ", "BS1 1AA", "LS2 7EW", "M1 4BT", "S1 2HE"];
const genders = ["male", "female", "other"];

async function main() {
	for (let i = 1; i <= 100; i++) {
		const first = firsts[Math.floor(Math.random() * firsts.length)];
		const last = lasts[Math.floor(Math.random() * lasts.length)];
		const gender = genders[Math.floor(Math.random() * genders.length)];
		const street = streets[Math.floor(Math.random() * streets.length)];
		const town = towns[Math.floor(Math.random() * towns.length)];
		const postcode = postcodes[Math.floor(Math.random() * postcodes.length)];
		const year = 1950 + Math.floor(Math.random() * 50);

		const form: any = {
			session_id: String(i),
			application_reference: `GRU-${100000 + i}-2026`,
			name: `${first} ${last}`,
			email: `person${i}@example.com`,
			gender: gender,
			date_of_birth: `${year}-06-15`,
			phone_number: `0207${1000000 + i}`,
			mobile_number: `07${400000000 + i}`,
			address: {
				address_line_1: street,
				address_line_2: town,
				postcode: postcode,
				country: "United Kingdom",
			},
		};

		// a few bad ones so the failure paths show up in the logs
		if (i === 13 || i === 37) delete form.gender;
		if (i === 25) form.name = "NoLastName";

		const res = await fetch("http://localhost:3000/ingest", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(form),
		});
		console.log(`session ${i} -> ${res.status}`);
		await sleep(2000);
	}
}

main();
