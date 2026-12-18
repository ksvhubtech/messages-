window.drawBloomSticker = function (name, pack, index) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 512;
  const c = canvas.getContext("2d");
  c.scale(2, 2);
  const ink = "#26374b";
  const palettes = {
    Faces: ["#ffe9a8", "#ffba62", "#7d4d22"],
    Love: ["#ffe0ec", "#f79bb5", "#9d3e61"],
    Celebrations: ["#e6deff", "#ad9be8", "#58428a"],
    Everyday: ["#d9f3e8", "#8dceb9", "#2c6c5a"]
  };
  const [light, dark, accent] = palettes[pack];
  c.lineCap = c.lineJoin = "round";
  function ellipse(x, y, rx, ry, fill) {
    c.beginPath(); c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    c.fillStyle = fill; c.fill();
  }
  function line(points, color = ink, width = 4) {
    c.beginPath(); c.moveTo(...points[0]);
    for (const point of points.slice(1)) c.lineTo(...point);
    c.strokeStyle = color; c.lineWidth = width; c.stroke();
  }
  function heart(x, y, size, color = "#e9678b") {
    c.save(); c.translate(x, y); c.scale(size / 20, size / 20);
    c.beginPath(); c.moveTo(0, 8);
    c.bezierCurveTo(-24, -6, -13, -23, 0, -12);
    c.bezierCurveTo(13, -23, 24, -6, 0, 8);
    c.fillStyle = color; c.fill(); c.restore();
  }
  function star(x, y, radius, color) {
    c.beginPath();
    for (let i = 0; i < 10; i++) {
      const angle = -Math.PI / 2 + i * Math.PI / 5;
      const r = i % 2 ? radius * .46 : radius;
      if (!i) c.moveTo(x + Math.cos(angle) * r, y + Math.sin(angle) * r);
      else c.lineTo(x + Math.cos(angle) * r, y + Math.sin(angle) * r);
    }
    c.closePath(); c.fillStyle = color; c.fill();
  }
  function rounded(x, y, width, height, radius, fill, stroke) {
    c.beginPath(); c.roundRect(x, y, width, height, radius);
    c.fillStyle = fill; c.fill();
    if (stroke) { c.strokeStyle = stroke; c.lineWidth = 3; c.stroke(); }
  }
  function closedEye(x, y) {
    c.beginPath(); c.moveTo(x - 9, y);
    c.quadraticCurveTo(x, y - 10, x + 9, y);
    c.strokeStyle = ink; c.lineWidth = 4; c.stroke();
  }
  function smile(open = false) {
    c.beginPath(); c.moveTo(103, 120);
    c.quadraticCurveTo(128, open ? 159 : 144, 153, 120);
    if (open) { c.closePath(); c.fillStyle = ink; c.fill(); ellipse(128, 136, 12, 4, "#ee91a1"); }
    else { c.strokeStyle = ink; c.lineWidth = 4; c.stroke(); }
  }
  c.shadowColor = "#24364726"; c.shadowBlur = 10; c.shadowOffsetY = 4;
  ellipse(128, 109, 88, 88, "#fff");
  c.shadowColor = "transparent";
  const gradient = c.createLinearGradient(64, 34, 178, 181);
  gradient.addColorStop(0, light); gradient.addColorStop(1, dark);
  ellipse(128, 109, 79, 79, gradient);
  c.save(); c.globalAlpha = .45; ellipse(103, 62, 31, 12, "#fff"); c.restore();
  ellipse(81, 117, 12, 6, "#ed8b9755"); ellipse(175, 117, 12, 6, "#ed8b9755");

  const sleepy = ["Good night", "Busy"].includes(name);
  const delighted = ["Happy", "Laugh", "Hooray", "Party", "Cheers", "Hug", "Thank you"].includes(name);
  if (name === "Cool") {
    rounded(79, 88, 43, 26, 8, ink); rounded(134, 88, 43, 26, 8, ink);
    line([[121, 95], [135, 95]]); line([[83, 91], [73, 87]]);
    line([[98, 91], [87, 104]], "#ffffff70", 3);
    line([[154, 91], [143, 104]], "#ffffff70", 3);
  } else if (["Love", "Besties", "Miss you"].includes(name)) {
    heart(101, 100, 13); heart(155, 100, 13);
  } else if (delighted || sleepy) {
    closedEye(100, 99); closedEye(156, 99);
  } else {
    ellipse(101, 99, 5, name === "Wow" ? 9 : 7, ink);
    ellipse(155, 99, 5, name === "Wow" ? 9 : 7, ink);
    ellipse(102, 97, 1.5, 2, "#fff"); ellipse(156, 97, 1.5, 2, "#fff");
  }
  if (["Wow", "Oops"].includes(name)) {
    ellipse(128, 131, name === "Wow" ? 10 : 6, name === "Wow" ? 14 : 8, ink);
    line([[91, 77], [109, 73]], ink, 3); line([[146, 73], [164, 77]], ink, 3);
  } else if (sleepy) {
    line([[116, 132], [140, 132]], ink, 3);
  } else smile(delighted);

  if (pack === "Love") {
    heart(45, 54, 17); heart(208, 76, 11, "#ce6d99");
    if (["Hug", "Care"].includes(name)) {
      line([[72, 152], [99, 169], [128, 158]], accent, 12);
      line([[184, 152], [157, 169], [128, 158]], accent, 12);
      heart(128, 165, 26, "#e9678b");
    }
    if (name === "Miss you") {
      ellipse(175, 132, 5, 9, "#7abce2");
    }
  } else if (pack === "Celebrations") {
    for (let i = 0; i < 6; i++) {
      c.save(); c.translate(25 + i * 41, 31 + (i % 3) * 21);
      c.rotate((i + index) * .8);
      rounded(-3, -6, 6, 12, 2, ["#e5a84e", "#8cbfb5", "#b794d3"][i % 3]);
      c.restore();
    }
    if (["Well done", "You rock", "Congrats"].includes(name)) {
      star(180, 155, 29, "#fff");
      star(180, 155, 24, "#f6ce70");
      star(180, 155, 12, "#e9ab44");
    } else {
      c.beginPath(); c.moveTo(91, 51); c.lineTo(137, 8); c.lineTo(158, 53); c.closePath();
      c.fillStyle = accent; c.fill(); ellipse(137, 10, 7, 7, "#f6ce70");
      line([[109, 42], [144, 38]], "#f7e4a4", 5);
    }
  } else if (pack === "Everyday") {
    if (name === "Coffee time") {
      c.beginPath(); c.arc(166, 157, 13, 0, Math.PI * 2);
      c.strokeStyle = "#fff"; c.lineWidth = 8; c.stroke();
      rounded(101, 136, 60, 42, [4, 4, 14, 14], "#fff", accent);
      ellipse(131, 140, 24, 5, "#765345");
      line([[120, 128], [116, 119], [120, 111]], "#ffffffb0", 3);
      line([[139, 128], [135, 119], [139, 111]], "#ffffffb0", 3);
    } else if (name === "Good night") {
      ellipse(192, 49, 22, 24, "#fff4b7");
      ellipse(201, 40, 20, 23, "#fff");
      star(53, 63, 9, "#d5b65d");
      c.font = "bold 18px sans-serif"; c.fillStyle = accent; c.fillText("z", 176, 89); c.fillText("Z", 193, 72);
    } else if (name === "Good morning") {
      ellipse(193, 46, 16, 16, "#f4c864");
      for (let i = 0; i < 8; i++) {
        const angle = i * Math.PI / 4;
        line([[193 + Math.cos(angle) * 22, 46 + Math.sin(angle) * 22],
          [193 + Math.cos(angle) * 28, 46 + Math.sin(angle) * 28]], "#e6b24e", 3);
      }
    } else if (name === "Busy") {
      rounded(60, 143, 136, 37, 8, ink);
      rounded(71, 149, 114, 24, 4, "#97b8b6");
      line([[48, 181], [208, 181]], "#fff", 8);
    } else if (name === "On my way") {
      line([[29, 112], [52, 112]], accent, 4); line([[23, 125], [45, 125]], accent, 4);
      line([[185, 153], [220, 153], [208, 141]], accent, 6);
      line([[220, 153], [208, 165]], accent, 6);
    } else {
      ellipse(191, 153, 23, 23, "#fff");
      ellipse(191, 153, 19, 19, accent);
      line([[181, 153], [188, 160], [202, 145]], "#fff", 4);
    }
  } else {
    if (name === "Hello") {
      line([[184, 143], [201, 126], [204, 103]], accent, 10);
      line([[218, 91], [222, 82]], accent, 3); line([[224, 105], [234, 103]], accent, 3);
    } else if (name === "Laugh") {
      ellipse(75, 120, 5, 10, "#79bce2"); ellipse(181, 120, 5, 10, "#79bce2");
    } else if (name === "Oops") {
      ellipse(181, 75, 6, 11, "#79bce2");
    } else star(200, 57, 14, "#e5ad46");
  }
  c.font = "800 20px 'DM Sans', sans-serif";
  c.textAlign = "center"; c.textBaseline = "middle";
  const width = Math.min(230, Math.max(116, c.measureText(name).width + 30));
  c.shadowColor = "#24364720"; c.shadowBlur = 7; c.shadowOffsetY = 3;
  rounded(128 - width / 2, 186, width, 43, 16, "#fff");
  c.shadowColor = "transparent";
  c.fillStyle = accent; c.fillText(name, 128, 208, width - 18);
  return canvas;
};
