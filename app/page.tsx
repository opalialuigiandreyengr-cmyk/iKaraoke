"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Mic, Smartphone, Trophy, Tv } from "lucide-react";
import { isValidRoomCode, normalizeRoomCode } from "@/lib/roomCode";

export default function Home() {
  const router = useRouter();
  const [code, setCode] = useState("");
  const valid = isValidRoomCode(code);

  return (
    <main className="home vk-remote">
      <h1 className="ik-logo vk-logo home-logo">
        <Mic className="brand-icon" />
        <span>
                <span className="i">i</span>Karaoke
              </span>
      </h1>
      <p className="lead">Songs play on the TV. Everyone reserves and controls from their phone.</p>

      <div className="home-cards">
        <section className="card">
          <h2>
            <Tv className="ic" /> On the TV
          </h2>
          <p>Open this site in your TV&apos;s browser and start the TV screen.</p>
          <Link href="/tv" className="btn btn-primary btn-big" autoFocus>
            Open TV screen
          </Link>
        </section>

        <section className="card">
          <h2>
            <Smartphone className="ic" /> On your phone
          </h2>
          <p>Scan the QR code on the TV, or type the room code shown there.</p>
          <form
            className="join"
            onSubmit={(e) => {
              e.preventDefault();
              if (valid) router.push(`/r/${code}`);
            }}
          >
            <input
              className="input code-input"
              inputMode="text"
              autoCapitalize="characters"
              autoComplete="off"
              placeholder="ROOM CODE"
              value={code}
              onChange={(e) => setCode(normalizeRoomCode(e.target.value))}
              aria-label="Room code"
            />
            <button className="btn btn-primary" disabled={!valid}>
              Join
            </button>
          </form>
        </section>
      </div>

      <ul className="features">
        <li>
          <Smartphone className="ic" /> Phones are the remote: search, reserve, play, skip, volume
        </li>
        <li>
          <Mic className="ic" /> Mic score from the singer&apos;s phone
        </li>
        <li>
          <Trophy className="ic" /> Top singers of the night
        </li>
      </ul>
    </main>
  );
}
